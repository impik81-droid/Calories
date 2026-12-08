// Слияние данных семьи: у каждой записи есть id и u (время изменения).
// Удаление — tombstone {id, u}. Побеждает большая метка u.
// Записи только с одного телефона сохраняются, поэтому параллельные правки не затирают друг друга.

const MAX_ITEMS = 20000;
const MAX_TOMBS = 5000;

function rawNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function cleanId(id) {
  return typeof id === 'string' && id.length > 0 && id.length <= 80 ? id : '';
}

export function mergeByStamp(serverItems, clientItems, serverTombs, clientTombs) {
  const items = new Map();
  const tombs = new Map();

  const addItem = (it) => {
    if (!it || typeof it !== 'object') return;
    const id = cleanId(it.id);
    if (!id) return;
    const prev = items.get(id);
    if (!prev || rawNum(it.u) > rawNum(prev.u)) items.set(id, it);
  };
  const addTomb = (t) => {
    if (!t || typeof t !== 'object') return;
    const id = cleanId(t.id);
    if (!id) return;
    const u = rawNum(t.u);
    if (u > (tombs.get(id) || 0)) tombs.set(id, u);
  };

  (Array.isArray(serverItems) ? serverItems : []).slice(0, MAX_ITEMS).forEach(addItem);
  (Array.isArray(clientItems) ? clientItems : []).slice(0, MAX_ITEMS).forEach(addItem);
  (Array.isArray(serverTombs) ? serverTombs : []).slice(0, MAX_TOMBS).forEach(addTomb);
  (Array.isArray(clientTombs) ? clientTombs : []).slice(0, MAX_TOMBS).forEach(addTomb);

  for (const [id, u] of tombs) {
    const it = items.get(id);
    if (!it) continue;
    if (rawNum(it.u) <= u) items.delete(id);
    else tombs.delete(id);
  }

  const tombList = [...tombs.entries()]
    .map(([id, u]) => ({ id, u }))
    .sort((a, b) => b.u - a.u)
    .slice(0, MAX_TOMBS);

  return { items: [...items.values()], tombs: tombList };
}

export function mergeWater(serverWater, serverU, clientWater, clientU) {
  const water = {};
  const waterU = {};
  const sources = [serverWater, clientWater, serverU, clientU];
  const pids = new Set();
  for (const src of sources) {
    if (src && typeof src === 'object' && !Array.isArray(src)) {
      for (const pid of Object.keys(src)) if (cleanId(pid)) pids.add(pid);
    }
  }
  for (const pid of pids) {
    const dates = new Set([
      ...Object.keys((serverWater && serverWater[pid]) || {}),
      ...Object.keys((clientWater && clientWater[pid]) || {}),
    ]);
    const day = {};
    const dayU = {};
    for (const date of dates) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      const su = rawNum(serverU && serverU[pid] && serverU[pid][date]);
      const cu = rawNum(clientU && clientU[pid] && clientU[pid][date]);
      const sv = rawNum(serverWater && serverWater[pid] && serverWater[pid][date]);
      const cv = rawNum(clientWater && clientWater[pid] && clientWater[pid][date]);
      let value;
      let u;
      if (cu > su) { value = cv; u = cu; }
      else if (su > cu) { value = sv; u = su; }
      else { value = Math.max(sv, cv); u = su || cu; }
      if (value > 0 || u > 0) {
        day[date] = Math.max(0, value);
        if (u) dayU[date] = u;
      }
    }
    if (Object.keys(day).length) water[pid] = day;
    if (Object.keys(dayU).length) waterU[pid] = dayU;
  }
  return { water, waterU };
}

function flatWeight(weight) {
  const out = [];
  if (!weight || typeof weight !== 'object' || Array.isArray(weight)) return out;
  for (const [pid, arr] of Object.entries(weight)) {
    if (!cleanId(pid) || !Array.isArray(arr)) continue;
    for (const item of arr) {
      if (item && typeof item === 'object' && cleanId(item.id)) {
        out.push({ ...item, profileId: cleanId(item.profileId) || pid });
      }
    }
  }
  return out;
}

function groupWeight(items) {
  const weight = {};
  for (const item of items) {
    const pid = cleanId(item.profileId) || 'u1';
    if (!weight[pid]) weight[pid] = [];
    weight[pid].push(item);
  }
  return weight;
}

function asObject(v) {
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}

export function mergeUser(server, client) {
  const s = asObject(server);
  const c = asObject(client);
  const profiles = mergeByStamp(s.profiles, c.profiles, s.profileTomb, c.profileTomb);
  if (!profiles.items.length) {
    const fallback = (Array.isArray(c.profiles) && c.profiles[0]) || (Array.isArray(s.profiles) && s.profiles[0]);
    if (fallback && cleanId(fallback.id)) profiles.items = [fallback];
  }
  const diary = mergeByStamp(s.diary, c.diary, s.diaryTomb, c.diaryTomb);
  const dishes = mergeByStamp(s.dishes, c.dishes, s.dishTomb, c.dishTomb);
  const weight = mergeByStamp(flatWeight(s.weight), flatWeight(c.weight), s.weightTomb, c.weightTomb);
  const water = mergeWater(s.water, s.waterU, c.water, c.waterU);
  const profileIds = new Set(profiles.items.map((p) => p.id));
  return {
    profiles: profiles.items,
    diary: diary.items.filter((d) => !d.profileId || profileIds.has(d.profileId)),
    dishes: dishes.items,
    water: water.water,
    waterU: water.waterU,
    weight: groupWeight(weight.items.filter((w) => !w.profileId || profileIds.has(w.profileId))),
    diaryTomb: diary.tombs,
    dishTomb: dishes.tombs,
    profileTomb: profiles.tombs,
    weightTomb: weight.tombs,
  };
}
