// Разбор ответа vision-модели в список продуктов.
// Основная модель — Llama 4 Scout (лучше дробит тарелку на продукты).
// Запасная — Llama 3.2 11B Vision, у неё поле image и тот же разбор ответа.
// Ответ Workers AI бывает строкой и уже разобранным объектом { items: [...] }.
// Петля «капуста 170, капуста 170, капуста 170…» обрывается на третьей копии того же веса.
// Одинаковые позиции схлопываются, в списке на проверке не больше MAX_PLATE_ITEMS.

export const VISION_MODEL = '@cf/meta/llama-4-scout-17b-16e-instruct';
export const FALLBACK_VISION_MODEL = '@cf/meta/llama-3.2-11b-vision-instruct';
export const MAX_PLATE_ITEMS = 10;
// 8–10 коротких позиций укладываются, а длинная петля обрывается раньше, чем при 1200.
const VISION_MAX_TOKENS = 700;
const SCAN_LIMIT = 24;
const GRAM_SUM_CAP = 1200;

const SYSTEM = 'Ты помощник дневника питания. Отвечаешь только JSON на русском, без пояснений. Каждый продукт — один раз.';

const PROMPT = [
  'На фото еда. Перечисли каждый видимый продукт отдельной позицией, каждый продукт ровно один раз.',
  'Одинаковые куски одного продукта сложи в одну строку и не повторяй название.',
  'Не склеивай миску в одно блюдо: «салат», «боул», «овощи» или «гарнир» — это не продукт, если внутри видны разные куски.',
  'Пример: тофу, кукуруза, эдамаме, помидор и капуста — пять разных позиций, а не «салат 500 г» и не повтор одной строки.',
  'Название короткое, по-русски, как в дневнике: тофу, кукуруза, эдамаме, помидор, капуста.',
  'grams — сколько граммов видно именно этого продукта. Ложка кукурузы — около 40–80 г, не вес всей миски.',
  'k, p, f, c — калории, белки, жиры и углеводы на 100 г, не на порцию. Если в КБЖУ не уверен, всё равно укажи продукт и граммы.',
  'Не добавляй то, чего не видно. Не больше 8 позиций. Пустая тарелка: {"items":[]}.',
  'Только один JSON и конец ответа: {"items":[{"name":"кукуруза","grams":60,"k":96,"p":3.4,"f":1.5,"c":21}]}',
].join(' ');

const FOOD_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          grams: { type: 'number' },
          k: { type: 'number' },
          p: { type: 'number' },
          f: { type: 'number' },
          c: { type: 'number' },
        },
        required: ['name', 'grams'],
      },
    },
  },
  required: ['items'],
};

const COOKED = new Set(['вареная', 'вареный', 'вареное', 'варенная', 'тушеная', 'тушеный', 'тушеное', 'жареная', 'жареный', 'жареное', 'сырая', 'сырой', 'сырое', 'запеченная', 'запеченный']);
const ENDING = /^(а|я|ы|и|у|ю|е|о|ой|ый|ий|ая|яя|ое|ее|ом|ем|ам|ям)$/;

function round1(n) {
  return Math.round(n * 10) / 10;
}

function clamp(v, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.min(max, Math.max(min, n));
}

export function normFoodName(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^a-zа-я0-9\s-]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function foodStem(value) {
  const parts = normFoodName(value).split(' ').filter(Boolean);
  while (parts.length > 1 && COOKED.has(parts[parts.length - 1])) parts.pop();
  return parts.join(' ');
}

function sameStem(a, b) {
  if (a === b) return a.length >= 3;
  if (!a || !b || a.length < 4 || b.length < 4) return false;
  const [sh, ln] = a.length <= b.length ? [a, b] : [b, a];
  if (!ln.startsWith(sh) || ln.charAt(sh.length) === ' ') return false;
  return ENDING.test(ln.slice(sh.length));
}

function samePlateFood(a, b) {
  const ra = normFoodName(a && a.refName);
  const rb = normFoodName(b && b.refName);
  if (ra && rb && ra === rb) return true;
  return sameStem(foodStem(a && a.name), foodStem(b && b.name));
}

function median(values) {
  const nums = values.map(Number).filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (!nums.length) return 0;
  const mid = Math.floor(nums.length / 2);
  if (nums.length % 2) return nums[mid];
  return (nums[mid - 1] + nums[mid]) / 2;
}

function gramsClose(a, b) {
  const d = Math.abs(a - b);
  return d <= 3 || d <= 0.03 * Math.max(a, b);
}

// Повтор одного и того же числа — одна оценка, её не умножают на число копий.
// Заметно разные веса одного продукта — разные куски, их складывают, но не выше порции тарелки.
export function mergeFoodGrams(values) {
  const vals = values.map(Number).filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (!vals.length) return 100;
  if (vals.length === 1) return round1(vals[0]);
  const clusters = [];
  for (const v of vals) {
    const last = clusters[clusters.length - 1];
    if (last && gramsClose(last.anchor, v)) last.vals.push(v);
    else clusters.push({ anchor: v, vals: [v] });
  }
  const lo = vals[0];
  const hi = vals[vals.length - 1];
  const tightLoop = vals.length >= 4 && hi <= lo * 1.25 + 8;
  if (clusters.length === 1 || tightLoop) return round1(median(vals));
  const sum = clusters.reduce((total, cluster) => total + median(cluster.vals), 0);
  return round1(Math.min(GRAM_SUM_CAP, sum));
}

function pickName(group) {
  let best = group[0].name;
  for (const it of group) {
    if (String(it.name).trim().length < String(best).trim().length) best = it.name;
  }
  return best;
}

function mergeGroup(group) {
  const ref = group.find((it) => it.fromRef && it.refName);
  const macros = ref ? [ref] : group;
  const item = {
    name: pickName(group),
    grams: mergeFoodGrams(group.map((it) => it.grams)),
    k: round1(median(macros.map((it) => it.k))),
    p: round1(median(macros.map((it) => it.p))),
    f: round1(median(macros.map((it) => it.f))),
    c: round1(median(macros.map((it) => it.c))),
  };
  if (ref) {
    item.fromRef = true;
    item.refName = ref.refName;
  }
  return item;
}

export function collapseFoodItems(items) {
  if (!Array.isArray(items) || !items.length) return [];
  const groups = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    let hit = null;
    for (const group of groups) {
      if (group.some((prev) => samePlateFood(prev, item))) { hit = group; break; }
    }
    if (hit) hit.push(item);
    else if (groups.length < MAX_PLATE_ITEMS) groups.push([item]);
  }
  return groups.map(mergeGroup);
}

function matchingBrace(text, start) {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function salvageFoodObjects(text) {
  const found = [];
  let i = 0;
  while (i < text.length && found.length < SCAN_LIMIT) {
    const start = text.indexOf('{', i);
    if (start < 0) break;
    const end = matchingBrace(text, start);
    if (end < 0) { i = start + 1; continue; }
    try {
      const obj = JSON.parse(text.slice(start, end + 1));
      if (obj && typeof obj === 'object' && !Array.isArray(obj) && (obj.name || obj.title)) found.push(obj);
    } catch { /* незакрытый или чужой объект */ }
    i = end + 1;
  }
  return found;
}

function collectQuotedNames(input) {
  let text = '';
  if (typeof input === 'string') text = input;
  else if (input && typeof input === 'object') {
    try { text = JSON.stringify(input); } catch { return []; }
  } else return [];
  const names = [];
  const re = /"name"\s*:\s*"((?:\\.|[^"\\])*)"/g;
  let match;
  while ((match = re.exec(text)) && names.length < 40) names.push(foodStem(match[1]));
  return names;
}

function longestRun(keys) {
  let run = 0;
  let best = 0;
  let prev = '';
  for (const key of keys) {
    if (key && key === prev) run += 1;
    else { run = key ? 1 : 0; prev = key; }
    if (run > best) best = run;
  }
  return best;
}

export function parseFoodResponse(input) {
  return collapseFoodItems(readFoodItems(input).items);
}

function coerceFoodJson(input) {
  if (input == null) return null;
  if (typeof input === 'object') return input;
  if (typeof input !== 'string' || !input.trim()) return null;
  const fenced = input.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = fenced ? fenced[1] : input;
  const start = raw.indexOf('{');
  const arrStart = raw.indexOf('[');
  const open = start >= 0 && (arrStart < 0 || start < arrStart) ? start : arrStart;
  const end = Math.max(raw.lastIndexOf('}'), raw.lastIndexOf(']'));
  const slice = open >= 0 && end > open ? raw.slice(open, end + 1) : raw;
  try { return JSON.parse(slice); } catch { return null; }
}

function readFoodItems(input) {
  const data = coerceFoodJson(input);
  const parsedOk = data != null && typeof data === 'object';
  let arr = [];
  if (parsedOk) {
    if (Array.isArray(data)) arr = data;
    else if (Array.isArray(data.items)) arr = data.items;
  } else if (typeof input === 'string') {
    arr = salvageFoodObjects(input);
  }
  const items = [];
  let stoppedForLoop = false;
  let lastKey = '';
  let prevGrams = null;
  let run = 0;
  for (const it of arr.slice(0, SCAN_LIMIT)) {
    const item = normalizeItem(it);
    if (!item) continue;
    const key = foodStem(item.name);
    const sameEstimate = key && key === lastKey && prevGrams != null && gramsClose(prevGrams, item.grams);
    if (sameEstimate) run += 1;
    else { run = 1; lastKey = key; }
    prevGrams = item.grams;
    // Третья подряд копия того же веса — петля, хвост ответа уже не еда.
    if (run >= 3) { stoppedForLoop = true; break; }
    items.push(item);
  }
  const nameRun = longestRun(collectQuotedNames(input));
  const broken = !parsedOk && typeof input === 'string' && input.includes('{');
  return {
    items,
    degenerate: stoppedForLoop || (broken && nameRun >= 2),
  };
}

function normalizeItem(it) {
  if (!it || typeof it !== 'object') return null;
  const name = String(it.name || it.title || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!name) return null;
  const grams = clamp(it.grams ?? it.weight ?? it.g, 5, 2000);
  const safeGrams = grams == null ? 100 : grams;
  const perContract = it.k != null || it.p != null || it.f != null || it.c != null
    || it.k100 != null || it.p100 != null || it.f100 != null || it.c100 != null;
  let k;
  let p;
  let f;
  let c;
  if (perContract) {
    k = clamp(it.k100 ?? it.k, 0, 900) || 0;
    p = clamp(it.p100 ?? it.p, 0, 100) || 0;
    f = clamp(it.f100 ?? it.f, 0, 100) || 0;
    c = clamp(it.c100 ?? it.c, 0, 100) || 0;
  } else {
    const factor = 100 / safeGrams;
    k = (clamp(it.kcal ?? it.calories, 0, 4000) || 0) * factor;
    p = (clamp(it.protein ?? it.proteins, 0, 400) || 0) * factor;
    f = (clamp(it.fat, 0, 400) || 0) * factor;
    c = (clamp(it.carbs ?? it.carbohydrates, 0, 400) || 0) * factor;
  }
  k = round1(clamp(k, 0, 900) || 0);
  p = round1(clamp(p, 0, 100) || 0);
  f = round1(clamp(f, 0, 100) || 0);
  c = round1(clamp(c, 0, 100) || 0);
  if (k === 0 && (p || f || c)) k = round1(Math.min(900, p * 4 + c * 4 + f * 9));
  return { name, grams: round1(safeGrams), k, p, f, c };
}

function unwrapAiPayload(result) {
  if (result == null) return null;
  if (typeof result === 'string') return result;
  if (Array.isArray(result.items) || Array.isArray(result)) return result;
  if (result.response != null) return result.response;
  if (result.result != null) return result.result;
  if (typeof result.description === 'string') return result.description;
  const content = result.choices && result.choices[0] && result.choices[0].message && result.choices[0].message.content;
  if (content != null) return content;
  return null;
}

export function foodsFromAi(result) {
  return parseFoodResponse(unwrapAiPayload(result));
}

// Точное имя или «кукуруза» → «Кукуруза варёная», если хвост — только способ приготовления.
// «салат» не цепляется к «Салат картофельный с яйцом».
export function matchReferenceFood(name, foods) {
  const query = normFoodName(name);
  if (!query || query.length < 3 || !Array.isArray(foods)) return null;
  const rows = foods.filter((food) => food && typeof food.name === 'string');
  const exact = rows.filter((food) => normFoodName(food.name) === query);
  if (exact.length) return preferReady(exact);
  const cooked = rows.filter((food) => {
    const full = normFoodName(food.name);
    if (!full.startsWith(query + ' ')) return false;
    const rest = full.slice(query.length).trim().split(' ').filter(Boolean);
    return rest.length === 1 && COOKED.has(rest[0]);
  });
  if (cooked.length === 1) return cooked[0];
  if (cooked.length > 1) return preferReady(cooked);
  return null;
}

function preferReady(list) {
  return [...list].sort((a, b) => readyScore(b) - readyScore(a))[0];
}

function readyScore(food) {
  if (food.state === 'Готовый') return 2;
  if (food.state === 'Сырой') return 1;
  return 0;
}

export function applyReference(items, foods) {
  if (!Array.isArray(items) || !items.length || !Array.isArray(foods) || !foods.length) return items || [];
  return items.map((item) => {
    const food = matchReferenceFood(item.name, foods);
    if (!food) return item;
    return {
      ...item,
      k: round1(Number(food.k) || 0),
      p: round1(Number(food.p) || 0),
      f: round1(Number(food.f) || 0),
      c: round1(Number(food.c) || 0),
      fromRef: true,
      refName: food.name,
    };
  });
}

export function visionMessages() {
  return [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: PROMPT },
  ];
}

function scoutPayload(dataUrl) {
  return {
    messages: [
      { role: 'system', content: SYSTEM },
      {
        role: 'user',
        content: [
          { type: 'image_url', image_url: { url: dataUrl } },
          { type: 'text', text: PROMPT },
        ],
      },
    ],
    max_tokens: VISION_MAX_TOKENS,
    temperature: 0.2,
    guided_json: FOOD_SCHEMA,
  };
}

function llama32Payload(dataUrl) {
  return {
    messages: visionMessages(),
    image: dataUrl,
    max_tokens: VISION_MAX_TOKENS,
    temperature: 0.2,
  };
}

function errorText(err) {
  if (!err) return '';
  if (typeof err === 'string') return err;
  const bits = [err.message, err.code, err.error, err.name];
  try { bits.push(JSON.stringify(err)); } catch { /* ignore */ }
  return bits.filter((part) => part != null).join(' ');
}

export function licenseAgreed(err) {
  const text = errorText(err);
  return /5016/.test(text) || /thank you for agreeing/i.test(text);
}

function needsLicense(err) {
  if (licenseAgreed(err)) return true;
  return /license|acceptable use|3007|must agree|agree to the/i.test(errorText(err));
}

async function agreeAndRetry(aiRun, model, payload) {
  try {
    await aiRun(model, { prompt: 'agree' });
  } catch (err) {
    if (!licenseAgreed(err)) throw err;
  }
  return aiRun(model, payload);
}

async function runVision(aiRun, model, payload) {
  try {
    return await aiRun(model, payload);
  } catch (err) {
    if (!needsLicense(err)) throw err;
    return agreeAndRetry(aiRun, model, payload);
  }
}

let foodsCache = null;

export async function loadFoodReference(env) {
  if (foodsCache) return foodsCache;
  try {
    if (!env || !env.ASSETS) return [];
    const res = await env.ASSETS.fetch(new Request('https://assets.local/foods.json'));
    if (!res.ok) return [];
    const data = await res.json();
    foodsCache = Array.isArray(data.foods) ? data.foods : [];
    return foodsCache;
  } catch {
    return [];
  }
}

export function clearFoodReferenceCache() {
  foodsCache = null;
}

function plateItems(read, foods) {
  return collapseFoodItems(applyReference(read.items, foods));
}

function chooseRead(primary, fallback, foods) {
  const primaryItems = plateItems(primary, foods);
  const fallbackItems = plateItems(fallback, foods);
  if (!fallbackItems.length) return primary;
  if (!primaryItems.length || fallbackItems.length > primaryItems.length) return fallback;
  return primary;
}

function warningFor(items, read) {
  if (!items.length) return 'Не удалось разобрать ответ. Сфотографируйте тарелку ближе или добавьте продукты вручную.';
  if (read.degenerate) return 'Модель повторила одну позицию — в списке она одна. Проверьте граммы.';
  return '';
}

async function runAndRead(aiRun, model, payload) {
  const result = await runVision(aiRun, model, payload);
  return readFoodItems(unwrapAiPayload(result));
}

export async function recognizeImage(aiRun, dataUrl, foods = []) {
  let model = VISION_MODEL;
  let read;
  try {
    read = await runAndRead(aiRun, VISION_MODEL, scoutPayload(dataUrl));
  } catch (err) {
    model = FALLBACK_VISION_MODEL;
    read = await runAndRead(aiRun, FALLBACK_VISION_MODEL, llama32Payload(dataUrl));
    console.log(JSON.stringify({
      level: 'info',
      path: '/api/recognize',
      fallback: FALLBACK_VISION_MODEL,
      message: errorText(err).slice(0, 180),
    }));
    const items = plateItems(read, foods);
    return { items, model, warning: warningFor(items, read) };
  }
  if (read.degenerate) {
    try {
      const fb = await runAndRead(aiRun, FALLBACK_VISION_MODEL, llama32Payload(dataUrl));
      if (chooseRead(read, fb, foods) === fb) {
        read = fb;
        model = FALLBACK_VISION_MODEL;
      }
      console.log(JSON.stringify({
        level: 'info',
        path: '/api/recognize',
        degenerate: true,
        model,
      }));
    } catch (err) {
      console.log(JSON.stringify({
        level: 'info',
        path: '/api/recognize',
        degenerate: true,
        fallback: 'failed',
        message: errorText(err).slice(0, 180),
      }));
    }
  }
  const items = plateItems(read, foods);
  return { items, model, warning: warningFor(items, read) };
}
