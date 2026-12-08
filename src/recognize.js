// Разбор ответа vision-модели в список продуктов.
// Основная модель — Llama 4 Scout (лучше дробит тарелку на продукты).
// Запасная — Llama 3.2 11B Vision, у неё поле image и тот же разбор ответа.
// Ответ Workers AI бывает строкой и уже разобранным объектом { items: [...] }.

export const VISION_MODEL = '@cf/meta/llama-4-scout-17b-16e-instruct';
export const FALLBACK_VISION_MODEL = '@cf/meta/llama-3.2-11b-vision-instruct';

const SYSTEM = 'Ты помощник дневника питания. Отвечаешь только JSON на русском, без пояснений.';

const PROMPT = [
  'На фото еда. Перечисли каждый видимый продукт отдельной позицией.',
  'Не склеивай миску в одно блюдо: «салат», «боул», «овощи» или «гарнир» — это не продукт, если внутри видны разные куски.',
  'Пример: тофу, кукуруза, эдамаме, помидор и капуста — это пять позиций, а не «салат 500 г».',
  'Название короткое, по-русски, как в дневнике: тофу, кукуруза, эдамаме, помидор, капуста.',
  'grams — сколько граммов видно именно этого продукта. Ложка кукурузы — около 40–80 г, не вес всей миски.',
  'k, p, f, c — калории, белки, жиры и углеводы на 100 г, не на порцию. Если в КБЖУ не уверен, всё равно укажи продукт и граммы.',
  'Не добавляй то, чего не видно. Пустая тарелка: {"items":[]}.',
  'Только JSON: {"items":[{"name":"кукуруза","grams":60,"k":96,"p":3.4,"f":1.5,"c":21}]}',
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

export function parseFoodResponse(input) {
  const data = coerceFoodJson(input);
  if (!data) return [];
  const arr = Array.isArray(data) ? data : Array.isArray(data.items) ? data.items : [];
  const out = [];
  for (const it of arr.slice(0, 16)) {
    const item = normalizeItem(it);
    if (item) out.push(item);
  }
  return out;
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

export function foodsFromAi(result) {
  if (result == null) return [];
  if (typeof result === 'string') return parseFoodResponse(result);
  if (Array.isArray(result.items) || Array.isArray(result)) return parseFoodResponse(result);
  if (result.response != null) return parseFoodResponse(result.response);
  if (result.result != null) return parseFoodResponse(result.result);
  if (typeof result.description === 'string') return parseFoodResponse(result.description);
  const content = result.choices && result.choices[0] && result.choices[0].message && result.choices[0].message.content;
  if (content != null) return parseFoodResponse(content);
  return [];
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
    max_tokens: 1200,
    temperature: 0.2,
    guided_json: FOOD_SCHEMA,
  };
}

function llama32Payload(dataUrl) {
  return {
    messages: visionMessages(),
    image: dataUrl,
    max_tokens: 1200,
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

export async function recognizeImage(aiRun, dataUrl, foods = []) {
  let model = VISION_MODEL;
  let result;
  try {
    result = await runVision(aiRun, VISION_MODEL, scoutPayload(dataUrl));
  } catch (err) {
    model = FALLBACK_VISION_MODEL;
    result = await runVision(aiRun, FALLBACK_VISION_MODEL, llama32Payload(dataUrl));
    console.log(JSON.stringify({
      level: 'info',
      path: '/api/recognize',
      fallback: FALLBACK_VISION_MODEL,
      message: errorText(err).slice(0, 180),
    }));
  }
  const items = applyReference(foodsFromAi(result), foods);
  return {
    items,
    model,
    warning: items.length ? '' : 'Не удалось разобрать ответ. Сфотографируйте тарелку ближе или добавьте продукты вручную.',
  };
}
