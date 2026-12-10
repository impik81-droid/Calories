import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

function extractFn(name) {
  const key = 'function ' + name + '(';
  const start = html.indexOf(key);
  assert.notEqual(start, -1, 'нет функции ' + name);
  let i = html.indexOf('(', start);
  let paren = 0;
  for (; i < html.length; i++) {
    const c = html[i];
    if (c === '(') paren++;
    else if (c === ')') {
      paren--;
      if (paren === 0) { i++; break; }
    }
  }
  while (html[i] === ' ' || html[i] === '\n') i++;
  assert.equal(html[i], '{', name);
  let depth = 0;
  for (; i < html.length; i++) {
    const c = html[i];
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return html.slice(start, i + 1);
    }
  }
  throw new Error('не закрыта функция ' + name);
}

function loadFns(names) {
  const src = names.map(extractFn).join('\n');
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(src + '\n' + names.map((n) => 'this.' + n + '=' + n + ';').join('\n'), sandbox);
  return sandbox;
}

const ui = loadFns(['dayChoiceLabel', 'cloneEntriesForCopy', 'catalogFacts', 'buildFoodEntry']);

test('подпись дня: сегодня, завтра, вчера или дата', () => {
  assert.equal(ui.dayChoiceLabel('2026-12-08', '2026-12-08'), 'Сегодня');
  assert.equal(ui.dayChoiceLabel('2026-12-09', '2026-12-08'), 'Завтра');
  assert.equal(ui.dayChoiceLabel('2026-12-07', '2026-12-08'), 'Вчера');
  const other = new Date('2026-03-15T00:00:00');
  assert.equal(
    ui.dayChoiceLabel('2026-03-15', '2026-12-08'),
    other.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' }),
  );
  assert.equal(ui.dayChoiceLabel('', '2026-12-08'), '');
});

test('копия записей сохраняет КБЖУ, граммы и партию, меняет id, день, приём и профиль', () => {
  const original = {
    id: 'a',
    profileId: 'old',
    date: '2026-12-01',
    meal: 'Обед',
    name: 'Рис белый',
    grams: 180,
    kcal: 500.4,
    p: 10.2,
    f: 1.5,
    c: 80,
    fromBatch: true,
    batchId: 'b1',
    batchDate: '2026-11-02',
    productId: 'p2',
    k100: 360,
    per100: { k: 360, p: 7, f: 1, c: 79 },
  };
  const [copy] = ui.cloneEntriesForCopy([original], {
    date: '2026-12-09',
    meal: 'Ужин',
    profileId: 'u1',
    now: 50,
    ids: ['new-1'],
  });
  assert.equal(copy.id, 'new-1');
  assert.notEqual(copy.id, original.id);
  assert.equal(copy.date, '2026-12-09');
  assert.equal(copy.meal, 'Ужин');
  assert.equal(copy.profileId, 'u1');
  assert.equal(copy.grams, 180);
  assert.equal(copy.kcal, 500.4);
  assert.equal(copy.p, 10.2);
  assert.equal(copy.f, 1.5);
  assert.equal(copy.c, 80);
  assert.equal(copy.fromBatch, true);
  assert.equal(copy.batchId, 'b1');
  assert.equal(copy.batchDate, '2026-11-02');
  assert.equal(copy.productId, 'p2');
  assert.equal(copy.name, 'Рис белый');
  assert.equal(copy.k100, 360);
  assert.equal(copy.u, 50);
  assert.equal(original.date, '2026-12-01');
  assert.equal(original.id, 'a');

  const [sameMeal] = ui.cloneEntriesForCopy([original], {
    date: '2026-12-08',
    profileId: 'u1',
    now: 3,
    ids: ['new-2'],
  });
  assert.equal(sameMeal.meal, 'Обед');
  assert.equal(sameMeal.grams, 180);
  assert.equal(sameMeal.batchId, 'b1');
});

test('каталог показывает КБЖУ продукта на 100 г, а не активную партию', () => {
  const facts = ui.catalogFacts({
    name: 'Грудка',
    brand: 'Петруха',
    k: 120,
    p: 23,
    f: 2,
    c: 0,
    batches: [{ id: 'b', k: 999, p: 1, f: 1, c: 1 }],
    activeBatchId: 'b',
  });
  assert.equal(facts.name, 'Грудка');
  assert.equal(facts.brand, 'Петруха');
  assert.equal(facts.k, 120);
  assert.equal(facts.p, 23);
  assert.equal(facts.f, 2);
  assert.equal(facts.c, 0);
  assert.equal(facts.batches, undefined);
  assert.equal(facts.activeBatchId, undefined);
  const catalog = extractFn('renderCatalog');
  assert.match(catalog, /catalogFacts/);
  assert.match(catalog, /editProduct/);
  assert.match(catalog, /delProduct/);
  assert.match(catalog, /на 100 г/);
  assert.equal(catalog.includes('openBatches'), false);
  assert.equal(catalog.includes('openBatch'), false);
  assert.equal(catalog.includes('Партии'), false);
  assert.equal(catalog.includes('activeBatch'), false);
  assert.equal(catalog.includes('В дневник'), false);
});

test('форма продукта не рисует партии, но при сохранении не стирает их', () => {
  const form = extractFn('productForm');
  assert.equal(form.includes('openBatch'), false);
  assert.equal(form.includes('Партии'), false);
  assert.equal(form.includes('Новая партия'), false);
  assert.match(form, /batches:p\.batches\|\|\[\]/);
  assert.match(form, /activeBatchId:p\.activeBatchId\|\|null/);
});

test('вкладка партий по-прежнему берёт все продукты каталога', () => {
  const page = extractFn('renderBatchesPage');
  assert.match(page, /db\.products\.filter/);
  assert.match(page, /openBatch/);
});

test('запись в дневник фиксирует КБЖУ активной партии, а не сырые цифры каталога', () => {
  const product = { id: 'p1', name: 'Грудка', k: 110, p: 23, f: 1, c: 0 };
  const en = { k: 146.7, p: 30.6, f: 1.4, c: 0, fromBatch: true, batch: { id: 'batch-9', date: '2026-12-01' } };
  const entry = ui.buildFoodEntry({
    mode: 'prod',
    product,
    en,
    grams: 150,
    meal: 'Обед',
    date: '2026-12-08',
    profileId: 'u1',
    id: 'e1',
  });
  assert.equal(entry.productId, 'p1');
  assert.equal(entry.grams, 150);
  assert.equal(entry.kcal, 146.7 * 1.5);
  assert.equal(entry.p, 30.6 * 1.5);
  assert.equal(entry.fromBatch, true);
  assert.equal(entry.batchId, 'batch-9');
  assert.equal(entry.batchDate, '2026-12-01');
  assert.notEqual(entry.kcal, 110 * 1.5);

  const loose = ui.buildFoodEntry({
    mode: 'barcode',
    info: { name: 'Йогурт', code: '4600000000001', k: 80, p: 4, f: 2, c: 10 },
    grams: 100,
    meal: 'Завтрак',
    date: '2026-12-08',
    profileId: 'u1',
    id: 'e2',
  });
  assert.equal(loose.productId, null);
  assert.equal(loose.kcal, 80);
  assert.equal(loose.k100, 80);
  assert.equal(loose.barcode, '4600000000001');
  assert.equal(loose.fromBatch, false);
});

test('на карточках приёмов пищи нет кнопки «Как вчера»', () => {
  assert.equal(html.includes('Как вчера'), false);
  assert.equal(html.includes('meal-tools'), false);
  const home = extractFn('renderHome');
  assert.equal(home.includes('Как вчера'), false);
  assert.equal(home.includes('copyMealFrom'), false);
  assert.match(home, /openAddSheet/);
  assert.match(home, /Ещё раз/);
  assert.match(home, /duplicateEntry/);
  assert.match(home, /Повторить день/);
  assert.match(home, /openRepeat/);
  assert.match(home, /class="plus"/);
  const repeat = extractFn('openRepeat');
  assert.match(repeat, /copyMealFrom/);
  assert.match(repeat, /Вчера целиком/);
  assert.match(extractFn('copyMealFrom'), /copyEntries/);
});

test('сканер нового продукта на весь экран, а детектор штрихкода прежний', () => {
  const form = extractFn('productForm');
  assert.match(form, /startBarcodeScanner\(\)/);
  assert.match(form, /Сканировать этикетку/);
  assert.match(form, /ocrFile/);
  assert.equal(form.includes('barcode-stage'), false);
  assert.equal(form.includes('barcodePanel'), false);
  assert.equal(html.includes('.barcode-stage'), false);
  assert.equal(html.includes('height:220px'), false);
  assert.equal(html.includes('id="scanDlg"'), false);
  assert.equal(html.includes('-webkit-backdrop-filter'), false);
  assert.match(html, /dialog\.scanning/);
  assert.match(html, /#camStage\.is-form #camVideo/);
  assert.match(html, /position:fixed;inset:0/);
  assert.match(html, /#camReader\{position:absolute;width:0;height:0/);
  assert.match(html, /id="camDiag"/);
  assert.match(html, /100dvh/);
  assert.match(extractFn('paintCamDiag'), /videoWidth/);
  assert.match(extractFn('paintCamDiag'), /readyState/);
  assert.match(extractFn('paintCamDiag'), /paused/);
  assert.match(extractFn('onCamHintTap'), /camHintTaps<5/);
  assert.match(extractFn('releaseOtherVideos'), /srcObject=null/);
  assert.match(extractFn('startBarcodeScanner'), /scanning/);
  assert.match(html, /id="camFormTorch"/);
  assert.match(html, />Фонарик</);
  assert.match(html, /id="camFormClose"/);
  assert.match(html, />Закрыть</);
  assert.match(html, /safe-area-inset-bottom/);
  assert.match(html, /safe-area-inset-left/);
  assert.match(html, /safe-area-inset-top/);
  const open = extractFn('startBarcodeScanner');
  assert.match(open, /startCam\('barcode','form'\)/);
  assert.equal(open.includes('getUserMedia'), false);
  assert.equal(open.includes('barcode-stage'), false);
  const native = extractFn('startNativeBarcode');
  const fallback = extractFn('startHtml5Barcode');
  assert.match(native, /vw\*0\.86/);
  assert.match(native, /vh\*0\.36/);
  assert.match(native, /now-last>70/);
  assert.match(fallback, /vw\*0\.86/);
  assert.match(fallback, /vh\*0\.36/);
  assert.match(fallback, /setTimeout\(tick, 180\)/);
  assert.match(extractFn('formScanFrame'), /rx=0\.86, ry=0\.36/);
  assert.match(extractFn('layoutCamFrame'), /w\*0\.78, h\*0\.46, 340/);
  assert.match(extractFn('startCam'), /startFormBarcodeDetect/);
  assert.match(extractFn('startCam'), /getUserMedia/);
  assert.match(extractFn('startCam'), /facingMode/);
  const frame = loadFns(['formScanFrame']).formScanFrame;
  const phone = frame(390, 844, 1280, 720);
  assert.ok(phone.fw >= 280 && phone.fh >= 240, JSON.stringify(phone));
  assert.ok(phone.fw / phone.fh <= 1.55, JSON.stringify(phone));
  assert.ok(phone.fh + 1 >= phone.fw / 1.5, JSON.stringify(phone));
  const pending = frame(390, 844, 0, 0);
  assert.ok(pending.fw >= 300 && pending.fh >= 300, JSON.stringify(pending));
  const wide = frame(800, 360, 1280, 720);
  assert.ok(wide.fw / wide.fh <= 1.51 && wide.fh >= 120, JSON.stringify(wide));
});

test('лист добавления, камера, штрихкод и копирование есть в разметке', () => {
  const need = [
    'Что вы ели на завтрак?',
    'Поиск',
    'Камера',
    'Штрих-код',
    '>Готово<',
    'Убедитесь, что блюдо хорошо освещено и полностью в кадре.',
    'Держите штрих-код в кадре, чтобы просканировать его.',
    'Сканировать штрих-код',
    '>Фото<',
    '>Вспышка<',
    'Редактировать',
    'Выбрать все',
    'Сбросить всё',
    'На какой день скопировать?',
    '>Копировать<',
    '>Скопировано<',
    'Добавить вручную',
    "const KEY='kbzhu_ai_v06'",
    'playsinline',
  ];
  for (const bit of need) assert.equal(html.includes(bit), true, bit);
  assert.match(extractFn('refreshTorch'), /caps\.torch/);
  assert.match(extractFn('startCam'), /getUserMedia/);
  assert.match(extractFn('startCam'), /facingMode/);
  assert.match(extractFn('confirmCopySelected'), /cloneEntriesForCopy/);
  assert.match(extractFn('copyEntries'), /cloneEntriesForCopy/);
});
