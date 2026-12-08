// Разбор ответа vision-модели в список продуктов.
// Модель: @cf/meta/llama-3.2-11b-vision-instruct (Workers AI, поле image).
// Перед первым вызовом аккаунт должен один раз согласиться с лицензией Meta: prompt "agree".

export const VISION_MODEL = '@cf/meta/llama-3.2-11b-vision-instruct';

const PROMPT = [
  'На фото тарелка или еда. Верни только JSON без пояснений и без markdown.',
  'Названия продуктов по-русски, как в дневнике питания.',
  'grams — оценка съедобной порции в граммах.',
  'k, p, f, c — калории, белки, жиры и углеводы на 100 г продукта, не на всю порцию.',
  'Не добавляй продукты, которых не видно. Если еды нет, верни {"items":[]}.',
  'Формат: {"items":[{"name":"гречка","grams":150,"k":132,"p":4.2,"f":1.1,"c":25}]}',
].join(' ');

function round1(n) {
  return Math.round(n * 10) / 10;
}

function clamp(v, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.min(max, Math.max(min, n));
}

export function parseFoodResponse(text) {
  if (typeof text !== 'string' || !text.trim()) return [];
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = fenced ? fenced[1] : text;
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  const slice = start >= 0 && end > start ? raw.slice(start, end + 1) : raw;
  let data;
  try { data = JSON.parse(slice); } catch { return []; }
  const arr = Array.isArray(data) ? data : Array.isArray(data.items) ? data.items : [];
  const out = [];
  for (const it of arr.slice(0, 12)) {
    const item = normalizeItem(it);
    if (item) out.push(item);
  }
  return out;
}

function normalizeItem(it) {
  if (!it || typeof it !== 'object') return null;
  const name = String(it.name || it.title || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!name) return null;
  const grams = clamp(it.grams ?? it.weight ?? it.g, 5, 2000);
  const safeGrams = grams == null ? 100 : grams;
  // Договор с моделью: k, p, f, c — на 100 г. kcal/protein/fat/carbs — на всю порцию.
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

export function visionMessages() {
  return [
    { role: 'system', content: 'Ты помощник дневника питания. Отвечаешь только JSON на русском.' },
    { role: 'user', content: PROMPT },
  ];
}

export function textOfAi(result) {
  if (!result) return '';
  if (typeof result === 'string') return result;
  if (typeof result.response === 'string') return result.response;
  if (typeof result.result === 'string') return result.result;
  if (typeof result.description === 'string') return result.description;
  return '';
}

function licenseError(err) {
  const msg = String(err && (err.message || err) || '');
  return /agree|license|acceptable use|3007|5016/i.test(msg);
}

export async function recognizeImage(aiRun, dataUrl) {
  const payload = {
    messages: visionMessages(),
    image: dataUrl,
    max_tokens: 900,
    temperature: 0.2,
  };
  let result;
  try {
    result = await aiRun(VISION_MODEL, payload);
  } catch (err) {
    if (!licenseError(err)) throw err;
    await aiRun(VISION_MODEL, { prompt: 'agree' });
    result = await aiRun(VISION_MODEL, payload);
  }
  const items = parseFoodResponse(textOfAi(result));
  return { items, warning: items.length ? '' : 'Не удалось разобрать ответ. Сфотографируйте тарелку ближе или добавьте продукты вручную.' };
}
