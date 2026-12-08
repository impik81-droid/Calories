import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeByStamp, mergeUser, mergeWater } from '../src/merge.js';
import { computeNorm, mifflinBmr } from '../src/norms.js';
import { readFileSync } from 'node:fs';
import { handleBarcode } from '../src/barcode.js';
import {
  applyReference, collapseFoodItems, FALLBACK_VISION_MODEL, foodsFromAi, matchReferenceFood,
  MAX_PLATE_ITEMS, mergeFoodGrams, parseFoodResponse, recognizeImage, VISION_MODEL, visionMessages,
} from '../src/recognize.js';
import { handleSync } from '../src/sync.js';
import { handleRecognize } from '../src/index.js';
import { createMemoryDb } from './memory-db.js';

const emptyUser = () => ({
  profiles: [], diary: [], dishes: [], water: {}, waterU: {}, weight: {},
  diaryTomb: [], dishTomb: [], profileTomb: [], weightTomb: [],
});

function user(partial) {
  return { ...emptyUser(), ...partial };
}

test('два телефона добавляют разные записи — обе остаются', () => {
  const phoneA = user({
    profiles: [{ id: 'u1', name: 'Я', u: 1, goals: { p: 1, f: 1, c: 1 } }],
    diary: [{ id: 'a', u: 10, profileId: 'u1', name: 'Омлет', grams: 100 }],
  });
  const phoneB = user({
    profiles: [{ id: 'u1', name: 'Я', u: 1, goals: { p: 1, f: 1, c: 1 } }],
    diary: [{ id: 'b', u: 11, profileId: 'u1', name: 'Рис', grams: 150 }],
  });
  const once = mergeUser(phoneA, phoneB);
  const twice = mergeUser(once, phoneA);
  const ids = twice.diary.map((d) => d.id).sort();
  assert.deepEqual(ids, ['a', 'b']);
});

test('более новая правка записи побеждает, tombstone удаляет старую копию', () => {
  const server = user({
    diary: [{ id: 'a', u: 5, name: 'Суп', grams: 200 }],
  });
  const edited = user({
    diary: [{ id: 'a', u: 8, name: 'Суп', grams: 250 }],
  });
  assert.equal(mergeUser(server, edited).diary[0].grams, 250);

  const deleted = user({ diary: [], diaryTomb: [{ id: 'a', u: 9 }] });
  assert.equal(mergeUser(edited, deleted).diary.length, 0);

  const readded = user({ diary: [{ id: 'a', u: 12, name: 'Суп', grams: 180 }] });
  const back = mergeUser(mergeUser(edited, deleted), readded);
  assert.equal(back.diary.length, 1);
  assert.equal(back.diary[0].grams, 180);
});

test('равные u не перетирают серверную копию клиентской', () => {
  const server = user({ diary: [{ id: 'a', u: 3, name: 'сервер' }] });
  const client = user({ diary: [{ id: 'a', u: 3, name: 'клиент' }] });
  assert.equal(mergeByStamp(server.diary, client.diary, [], []).items[0].name, 'сервер');
});

test('блюда, профили и вес сливаются по id, вода — по метке времени', () => {
  const server = user({
    profiles: [{ id: 'u1', u: 2, name: 'Я', goals: { p: 10, f: 10, c: 10 } }],
    dishes: [{ id: 'd1', u: 2, name: 'Борщ' }],
    weight: { u1: [{ id: 'w1', u: 2, profileId: 'u1', date: '2026-12-01', value: 80 }] },
    water: { u1: { '2026-12-08': 3 } },
    waterU: { u1: { '2026-12-08': 5 } },
  });
  const client = user({
    profiles: [
      { id: 'u1', u: 4, name: 'Я', goals: { p: 20, f: 10, c: 10 }, body: { sex: 'm' } },
      { id: 'u2', u: 4, name: 'Жена', goals: { p: 15, f: 8, c: 12 } },
    ],
    dishes: [{ id: 'd2', u: 3, name: 'Плов' }],
    dishTomb: [{ id: 'd1', u: 6 }],
    weight: { u1: [{ id: 'w2', u: 3, profileId: 'u1', date: '2026-12-08', value: 79 }] },
    water: { u1: { '2026-12-08': 1 } },
    waterU: { u1: { '2026-12-08': 1 } },
  });
  const merged = mergeUser(server, client);
  assert.equal(merged.profiles.length, 2);
  assert.equal(merged.profiles.find((p) => p.id === 'u1').goals.p, 20);
  assert.equal(merged.profiles.find((p) => p.id === 'u1').body.sex, 'm');
  assert.deepEqual(merged.dishes.map((d) => d.id), ['d2']);
  assert.equal(merged.weight.u1.length, 2);
  assert.equal(merged.water.u1['2026-12-08'], 3);
});

test('вода без меток берёт большее значение, чтобы не потерять стаканы', () => {
  const merged = mergeWater(
    { u1: { '2026-12-01': 2 } },
    {},
    { u1: { '2026-12-01': 5 } },
    {},
  );
  assert.equal(merged.water.u1['2026-12-01'], 5);
});

test('удаление профиля убирает его дневник', () => {
  const server = user({
    profiles: [{ id: 'u2', u: 1, name: 'Жена' }],
    diary: [{ id: 'x', u: 1, profileId: 'u2', name: 'Чай' }],
  });
  const client = user({
    profiles: [{ id: 'u1', u: 2, name: 'Я' }],
    profileTomb: [{ id: 'u2', u: 3 }],
    diaryTomb: [{ id: 'x', u: 3 }],
  });
  const merged = mergeUser(server, client);
  assert.deepEqual(merged.profiles.map((p) => p.id), ['u1']);
  assert.equal(merged.diary.length, 0);
});

test('Mifflin–St Jeor и формула ккал для мужчины на поддержке', () => {
  const bmr = mifflinBmr({ sex: 'm', weight: 80, height: 180, age: 30 });
  assert.equal(bmr, 1780);
  const norm = computeNorm({ sex: 'm', age: 30, height: 180, weight: 80, activity: 1.2, goal: 'keep' });
  assert.equal(norm.error, undefined);
  assert.equal(norm.p, 128);
  assert.equal(norm.f, 72);
  assert.equal(norm.c, 244);
  assert.equal(norm.kcal, norm.p * 4 + norm.c * 4 + norm.f * 9);
  assert.equal(norm.kcal, 2136);
  assert.equal(norm.proteinPer, 1.6);
});

test('похудение не опускает калории ниже безопасного порога', () => {
  const norm = computeNorm({
    sex: 'f', age: 45, height: 160, weight: 50, activity: 1.2, goal: 'lose', pace: 1,
  });
  assert.equal(norm.limited, true);
  assert.ok(norm.kcal >= 1200);
  assert.equal(norm.kcal, norm.p * 4 + norm.c * 4 + norm.f * 9);
  assert.equal(norm.proteinPer, 2);
  assert.ok(norm.pace <= 1 && norm.pace >= 0.1);
});

test('темп набора ограничен 0.75 кг в неделю', () => {
  const norm = computeNorm({
    sex: 'm', age: 28, height: 175, weight: 70, activity: 1.55, goal: 'gain', pace: 3,
  });
  assert.equal(norm.pace, 0.75);
  assert.equal(norm.proteinPer, 1.8);
  assert.equal(norm.kcal, norm.p * 4 + norm.c * 4 + norm.f * 9);
});

test('разбор JSON от модели: на 100 г и на порцию, мусор отбрасывается', () => {
  const fromFence = parseFoodResponse('Вот ответ:\n```json\n{"items":[{"name":"Гречка","grams":180,"k":132,"p":4.2,"f":1,"c":25},{"name":""}]}\n```');
  assert.equal(fromFence.length, 1);
  assert.equal(fromFence[0].name, 'Гречка');
  assert.equal(fromFence[0].grams, 180);
  assert.equal(fromFence[0].k, 132);

  const fromPortion = parseFoodResponse('{"items":[{"name":"Яблоко","grams":200,"kcal":104,"protein":0.6,"fat":0.4,"carbs":22}]}');
  assert.equal(fromPortion[0].grams, 200);
  assert.equal(fromPortion[0].k, 52);
  assert.ok(fromPortion[0].c > 10 && fromPortion[0].c < 12);
});

async function syncRequest(body, key = 'secret') {
  return new Request('https://calories.test/api/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Family-Key': key },
    body: JSON.stringify(body),
  });
}

test('синк без ключа — 401, с ключом сливает оба дневника и каталог с tombstone', async () => {
  const env = { DB: createMemoryDb(), FAMILY_KEY: 'secret' };
  const denied = await handleSync(await syncRequest({ products: [], user: emptyUser() }, 'nope'), env);
  assert.equal(denied.status, 401);

  const phoneA = await handleSync(await syncRequest({
    products: [{ id: 'p1', name: 'Рис', k: 360, p: 7, f: 1, c: 79, u: 5, batches: [{ id: 'b1' }], activeBatchId: 'b1' }],
    tomb: [],
    user: user({
      profiles: [{ id: 'u1', u: 2, name: 'Я', goals: { p: 170, f: 65, c: 200 } }],
      diary: [{ id: 'breakfast', u: 4, profileId: 'u1', name: 'Омлет', grams: 120, kcal: 180, p: 14, f: 12, c: 2 }],
    }),
    userU: 4,
  }), env);
  assert.equal(phoneA.status, 200);

  const phoneB = await handleSync(await syncRequest({
    products: [{ id: 'p9', name: 'Творог', k: 121, p: 17, f: 5, c: 2, u: 6, batches: [], activeBatchId: null }],
    tomb: [{ id: 'gone', u: 7 }],
    user: user({
      profiles: [{ id: 'u1', u: 2, name: 'Я', goals: { p: 170, f: 65, c: 200 } }],
      diary: [{ id: 'lunch', u: 8, profileId: 'u1', name: 'Рис', grams: 200, kcal: 720, p: 14, f: 2, c: 158 }],
    }),
    userU: 8,
  }), env);
  const body = await phoneB.json();
  const names = body.user.diary.map((d) => d.name).sort();
  assert.deepEqual(names, ['Омлет', 'Рис']);
  const rice = body.products.find((p) => p.id === 'p1');
  assert.equal(JSON.parse(rice.data).activeBatchId, 'b1');
  assert.equal(JSON.parse(rice.data).batches.length, 1);
  const gone = body.products.find((p) => p.id === 'gone');
  assert.equal(gone.deleted, 1);

  const stale = await handleSync(await syncRequest({
    products: [{ id: 'p1', name: 'Рис старый', k: 1, p: 0, f: 0, c: 0, u: 1, batches: [], activeBatchId: null }],
    tomb: [],
    user: user({
      profiles: [{ id: 'u1', u: 1, name: 'Я', goals: { p: 1, f: 1, c: 1 } }],
      diary: [{ id: 'breakfast', u: 1, profileId: 'u1', name: 'старое', grams: 1 }],
    }),
    userU: 1,
  }), env);
  const after = await stale.json();
  assert.equal(JSON.parse(after.products.find((p) => p.id === 'p1').data).name, 'Рис');
  assert.equal(after.user.diary.find((d) => d.id === 'breakfast').name, 'Омлет');
  assert.equal(after.user.profiles[0].goals.p, 170);
});

function barcodeDb(){
  const rows=new Map();
  return {
    prepare(sql){
      const params=[];
      const stmt={
        bind(...args){ params.push(...args); return stmt; },
        async run(){
          if(sql.includes('INSERT INTO barcodes')) rows.set(params[0], {data:params[1], u:params[2]});
          return {meta:{changes:1}};
        },
        async first(){ return rows.get(params[0])||null; },
      };
      return stmt;
    },
  };
}

test('семейный кэш штрихкода закрыт ключом и отдаёт сохранённый продукт', async () => {
  const env={DB:barcodeDb(), FAMILY_KEY:'secret'};
  const denied=await handleBarcode(new Request('https://calories.test/api/barcode',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code:'4601234567890'})}), env);
  assert.equal(denied.status, 401);
  const miss=await handleBarcode(new Request('https://calories.test/api/barcode',{method:'POST',headers:{'Content-Type':'application/json','X-Family-Key':'secret'},body:JSON.stringify({code:'4601234567890'})}), env);
  assert.deepEqual(await miss.json(), {hit:false});
  const save=await handleBarcode(new Request('https://calories.test/api/barcode',{method:'POST',headers:{'Content-Type':'application/json','X-Family-Key':'secret'},body:JSON.stringify({code:'4601234567890',product:{name:'Творог',brand:'Просто',category:'Молочные',k:121,p:17,f:5,c:2}})}), env);
  assert.equal((await save.json()).ok, true);
  const hit=await handleBarcode(new Request('https://calories.test/api/barcode',{method:'POST',headers:{'Content-Type':'application/json','X-Family-Key':'secret'},body:JSON.stringify({code:'4601234567890'})}), env);
  const body=await hit.json();
  assert.equal(body.hit, true);
  assert.equal(body.product.name, 'Творог');
  assert.equal(body.product.k, 121);
});

test('распознавание требует ключ и читает и строку, и объект ответа', async () => {
  const env = { FAMILY_KEY: 'secret', AI: { async run() { return { response: '{"items":[{"name":"Курица","grams":140,"k":170,"p":25,"f":6,"c":0}]}' }; } } };
  const noKey = await handleRecognize(new Request('https://calories.test/api/recognize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image: 'aaaa' }),
  }), env);
  assert.equal(noKey.status, 401);

  const ok = await handleRecognize(new Request('https://calories.test/api/recognize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Family-Key': 'secret' },
    body: JSON.stringify({ image: 'aaaa', mime: 'image/jpeg' }),
  }), env);
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.items[0].name, 'Курица');
  assert.equal(body.items[0].grams, 140);
  assert.equal(body.items[0].p, 25);

  const parsed = foodsFromAi({ response: { items: [{ name: 'салат', grams: 500, k: 100, p: 10, f: 10, c: 50 }] } });
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].name, 'салат');
  assert.equal(parsed[0].grams, 500);
  assert.equal(parsed[0].k, 100);
});

test('ошибка 5016 на agree считается согласием, затем повтор', async () => {
  const calls = [];
  const env = {
    FAMILY_KEY: 'secret',
    AI: {
      async run(model, payload) {
        calls.push(payload && payload.prompt === 'agree' ? 'agree' : 'vision');
        if (payload && payload.prompt === 'agree') {
          throw new Error("5016 Thank you for agreeing to Meta's license");
        }
        if (calls.filter((kind) => kind === 'vision').length === 1) {
          throw new Error('3007 You must agree to the license');
        }
        return { response: { items: [{ name: 'тофу', grams: 80, k: 80, p: 8, f: 4, c: 2 }] } };
      },
    },
  };
  const res = await handleRecognize(new Request('https://calories.test/api/recognize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Family-Key': 'secret' },
    body: JSON.stringify({ image: 'aaaa' }),
  }), env);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.items[0].name, 'тофу');
  assert.deepEqual(calls, ['vision', 'agree', 'vision']);
});

function food(name, grams, extra = {}) {
  return { name, grams, k: 100, p: 5, f: 2, c: 10, ...extra };
}

test('петля одного продукта схлопывается и не раздувает граммы', () => {
  const loop = Array.from({ length: 14 }, () => food('капуста', 170, { k: 23, p: 1.3, f: 0.1, c: 5.5 }));
  const items = parseFoodResponse(JSON.stringify({ items: loop }));
  assert.equal(items.length, 1);
  assert.equal(items[0].name, 'капуста');
  assert.equal(items[0].grams, 170);
  assert.equal(items[0].k, 23);
  assert.equal(mergeFoodGrams(loop.map((it) => it.grams)), 170);
  assert.equal(mergeFoodGrams([168, 170, 171, 169, 170, 172]), 170);
});

test('разные куски одного продукта складываются, потолок не даёт килограммов', () => {
  const tomatoes = parseFoodResponse(JSON.stringify({
    items: [food('помидор', 80), food('помидоры', 150)],
  }));
  assert.equal(tomatoes.length, 1);
  assert.equal(tomatoes[0].grams, 230);
  assert.equal(mergeFoodGrams([900, 800]), 1200);
});

test('третья копия того же веса обрывает хвост, разные куски и один повтор — нет', () => {
  const stopped = parseFoodResponse(JSON.stringify({
    items: [
      food('рис', 150),
      food('капуста', 170),
      food('капуста', 170),
      food('капуста', 170),
      food('морковь', 50),
    ],
  }));
  assert.deepEqual(stopped.map((it) => it.name), ['рис', 'капуста']);
  assert.equal(stopped[1].grams, 170);

  const pieces = parseFoodResponse(JSON.stringify({
    items: [food('помидор', 40), food('помидор', 80), food('помидор', 120), food('рис', 150)],
  }));
  assert.deepEqual(pieces.map((it) => it.name), ['помидор', 'рис']);
  assert.equal(pieces[0].grams, 240);

  const stutter = parseFoodResponse(JSON.stringify({
    items: [food('рис', 150), food('капуста', 170), food('капуста', 170), food('морковь', 50)],
  }));
  assert.deepEqual(stutter.map((it) => it.name), ['рис', 'капуста', 'морковь']);
  assert.equal(stutter[1].grams, 170);
});

test('похожие имена и один справочный продукт схлопываются, разные — нет', () => {
  const near = parseFoodResponse(JSON.stringify({
    items: [food('капуста', 170), food('Капуста варёная', 170)],
  }));
  assert.equal(near.length, 1);
  assert.equal(near[0].grams, 170);

  const distinct = parseFoodResponse(JSON.stringify({
    items: [food('капуста', 170), food('капуста белокочанная', 100), food('салат', 80), food('салат оливье', 150)],
  }));
  assert.deepEqual(distinct.map((it) => it.name), ['капуста', 'капуста белокочанная', 'салат', 'салат оливье']);

  const sameRef = collapseFoodItems([
    food('капуста', 170, { fromRef: true, refName: 'Капуста варёная', k: 23, p: 1.3, f: 0.1, c: 5.5 }),
    food('белокочанная', 90, { fromRef: true, refName: 'Капуста варёная', k: 23, p: 1.3, f: 0.1, c: 5.5 }),
  ]);
  assert.equal(sameRef.length, 1);
  assert.equal(sameRef[0].grams, 260);
  assert.equal(sameRef[0].refName, 'Капуста варёная');
  assert.equal(sameRef[0].k, 23);
});

test('в списке не больше десяти разных продуктов', () => {
  const many = Array.from({ length: 12 }, (_, i) => food(`продукт${String(i + 1).padStart(2, '0')}`, 40 + i));
  const items = parseFoodResponse(JSON.stringify({ items: many }));
  assert.equal(MAX_PLATE_ITEMS, 10);
  assert.equal(items.length, 10);
  assert.equal(items[0].name, 'продукт01');
  assert.equal(items[9].name, 'продукт10');
});

test('оборванный JSON петли всё равно даёт одну капусту', () => {
  const chunk = '{"name":"капуста","grams":170,"k":23,"p":1.3,"f":0.1,"c":5.5}';
  const text = `{"items":[${[chunk, chunk, chunk, chunk].join(',')},{"name":"капуста","grams":170,"k":23`;
  const items = parseFoodResponse(text);
  assert.equal(items.length, 1);
  assert.equal(items[0].name, 'капуста');
  assert.equal(items[0].grams, 170);
});

test('промпт запрещает повтор, а запрос ограничен по токенам', () => {
  const text = visionMessages().map((message) => message.content).join('\n');
  assert.match(text, /один раз/);
  assert.match(text, /не повторяй/i);
});

test('зацикленная капуста не подменяется единственным другим блюдом и берёт КБЖУ справочника', async () => {
  const calls = [];
  const foods = [{ name: 'Капуста варёная', state: 'Готовый', k: 23, p: 1.3, f: 0.1, c: 5.5 }];
  const out = await recognizeImage(async (model, payload) => {
    calls.push({ model, maxTokens: payload.max_tokens, guided: Boolean(payload.guided_json), image: Boolean(payload.image) });
    if (model === VISION_MODEL) {
      return { items: Array.from({ length: 14 }, () => ({ name: 'капуста', grams: 170, k: 99, p: 9, f: 9, c: 9 })) };
    }
    return { items: [{ name: 'салат', grams: 500, k: 80, p: 2, f: 4, c: 8 }] };
  }, 'data:image/jpeg;base64,aaaa', foods);
  assert.equal(out.items.length, 1);
  assert.equal(out.items[0].name, 'капуста');
  assert.equal(out.items[0].grams, 170);
  assert.equal(out.items[0].k, 23);
  assert.equal(out.items[0].p, 1.3);
  assert.equal(out.items[0].f, 0.1);
  assert.equal(out.items[0].c, 5.5);
  assert.equal(out.items[0].fromRef, true);
  assert.equal(out.items[0].refName, 'Капуста варёная');
  assert.equal(out.model, VISION_MODEL);
  assert.match(out.warning, /повтор/i);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].model, VISION_MODEL);
  assert.equal(calls[0].guided, true);
  assert.equal(calls[1].model, FALLBACK_VISION_MODEL);
  assert.equal(calls[1].image, true);
  assert.ok(calls[0].maxTokens <= 700 && calls[0].maxTokens >= 400);
  assert.equal(calls[1].maxTokens, calls[0].maxTokens);
});

test('если запасная модель видит больше продуктов, берётся она, а обычная тарелка не повторяет запрос', async () => {
  const loopCalls = [];
  const recovered = await recognizeImage(async (model) => {
    loopCalls.push(model);
    if (model === VISION_MODEL) {
      return { items: Array.from({ length: 8 }, () => food('капуста', 170, { k: 23, p: 1.3, f: 0.1, c: 5.5 })) };
    }
    return {
      items: [
        food('капуста', 170, { k: 23, p: 1.3, f: 0.1, c: 5.5 }),
        food('морковь', 40, { k: 35, p: 0.8, f: 0.1, c: 7 }),
        food('рис', 150, { k: 130, p: 2.5, f: 0.3, c: 28 }),
      ],
    };
  }, 'data:image/jpeg;base64,aaaa', []);
  assert.deepEqual(recovered.items.map((it) => it.name), ['капуста', 'морковь', 'рис']);
  assert.equal(recovered.items[0].grams, 170);
  assert.equal(recovered.model, FALLBACK_VISION_MODEL);
  assert.equal(recovered.warning, '');
  assert.deepEqual(loopCalls, [VISION_MODEL, FALLBACK_VISION_MODEL]);

  let plainCalls = 0;
  const plain = await recognizeImage(async () => {
    plainCalls += 1;
    return { items: [food('тофу', 80), food('кукуруза', 60)] };
  }, 'data:image/jpeg;base64,aaaa', []);
  assert.equal(plainCalls, 1);
  assert.deepEqual(plain.items.map((it) => it.name), ['тофу', 'кукуруза']);
  assert.equal(plain.warning, '');

  let emptyCalls = 0;
  const empty = await recognizeImage(async () => {
    emptyCalls += 1;
    return { items: [] };
  }, 'data:image/jpeg;base64,aaaa', []);
  assert.equal(emptyCalls, 1);
  assert.equal(empty.items.length, 0);
  assert.match(empty.warning, /Не удалось разобрать/);
});

test('справочник подставляет КБЖУ и не путает салат с готовым блюдом', () => {
  const foods = JSON.parse(readFileSync(new URL('../foods.json', import.meta.url), 'utf8')).foods;
  assert.equal(matchReferenceFood('эдамаме', foods).name, 'Эдамаме');
  assert.equal(matchReferenceFood('кукуруза', foods).name, 'Кукуруза');
  assert.equal(matchReferenceFood('капуста', foods).name, 'Капуста варёная');
  assert.equal(matchReferenceFood('салат', foods), null);
  const applied = applyReference([{ name: 'эдамаме', grams: 70, k: 1, p: 1, f: 1, c: 1 }], foods);
  assert.equal(applied[0].k, 109);
  assert.equal(applied[0].p, 11.2);
  assert.equal(applied[0].fromRef, true);
  assert.equal(applied[0].grams, 70);
});
