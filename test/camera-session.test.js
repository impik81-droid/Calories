import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

function loadCameraSession() {
  const start = html.indexOf('/* CAMERA_SESSION_START */');
  const end = html.indexOf('/* CAMERA_SESSION_END */');
  assert.ok(start > 0 && end > start);
  const code = html.slice(start, end);
  const context = { console, Promise, Error, setTimeout, clearTimeout };
  vm.createContext(context);
  vm.runInContext(code, context);
  assert.equal(typeof context.createCameraSession, 'function');
  assert.equal(code.includes('navigator'), false);
  return context.createCameraSession;
}

const createCameraSession = loadCameraSession();

function makeTrack() {
  return {
    enabled: true,
    readyState: 'live',
    stops: 0,
    log: [],
    stop() { this.stops += 1; this.readyState = 'ended'; this.enabled = false; },
    applyConstraints(constraints) { this.log.push(constraints); return Promise.resolve(); },
    getCapabilities() { return { torch: true, focusMode: ['continuous'] }; },
  };
}

function makeStream(track = makeTrack()) {
  return {
    track,
    getVideoTracks() { return [track]; },
    getTracks() { return [track]; },
  };
}

function makeVideo() {
  return {
    srcObject: null,
    paused: true,
    muted: false,
    playsInline: false,
    setAttribute() {},
    pause() { this.paused = true; },
    play() { this.paused = false; return Promise.resolve(); },
  };
}

function clocked() {
  let now = 0;
  let hidden = false;
  const queue = [];
  let seq = 1;
  let calls = 0;
  const streams = [];
  const clock = {
    now: () => now,
    setTimeout(fn, ms) {
      const id = seq++;
      queue.push({ id, fn, at: now + ms });
      return id;
    },
    clearTimeout(id) {
      const i = queue.findIndex((t) => t.id === id);
      if (i >= 0) queue.splice(i, 1);
    },
    advance(ms) {
      now += ms;
      const due = queue.filter((t) => t.at <= now).sort((a, b) => a.at - b.at || a.id - b.id);
      for (const t of due) {
        const i = queue.indexOf(t);
        if (i < 0) continue;
        queue.splice(i, 1);
        t.fn();
      }
    },
  };
  const session = createCameraSession({
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    hideMs: 60000,
    isHidden: () => hidden,
    getUserMedia(constraints) {
      calls += 1;
      clock.lastConstraints = constraints;
      const stream = makeStream();
      streams.push(stream);
      return Promise.resolve(stream);
    },
  });
  return {
    session,
    clock,
    streams,
    calls: () => calls,
    setHidden(v) { hidden = v; },
  };
}

test('сессия не запрашивает камеру, пока её не открыли', () => {
  const { calls } = clocked();
  assert.equal(calls(), 0);
});

test('повторное открытие и смена видео не вызывают getUserMedia снова', async () => {
  const { session, calls, streams } = clocked();
  const photo = makeVideo();
  const barcode = makeVideo();
  await session.attach(photo);
  await session.attach(barcode);
  session.pause();
  assert.equal(photo.srcObject, null);
  assert.equal(barcode.srcObject, null);
  assert.equal(streams[0].track.enabled, false);
  assert.equal(streams[0].track.stops, 0);
  assert.equal(streams[0].track.readyState, 'live');
  await session.attach(photo);
  assert.equal(calls(), 1);
  assert.equal(session.stats().calls, 1);
  assert.equal(photo.srcObject, streams[0]);
  assert.equal(streams[0].track.enabled, true);
  assert.deepEqual({ ...session.stats() }, {
    calls: 1, live: true, paused: false, torchOn: false, attached: true, enabled: true,
  });
});

test('два одновременных запроса делят один вызов getUserMedia', async () => {
  let resolve;
  let calls = 0;
  const session = createCameraSession({
    isHidden: () => false,
    getUserMedia() {
      calls += 1;
      return new Promise((res) => { resolve = res; });
    },
  });
  const first = session.acquire();
  const second = session.acquire();
  const stream = makeStream();
  resolve(stream);
  assert.equal(await first, stream);
  assert.equal(await second, stream);
  assert.equal(calls, 1);
  assert.equal(session.stats().calls, 1);
});

test('закрытие листа во время запроса оставляет поток выключенным и не запрашивает камеру ещё раз', async () => {
  let resolve;
  const session = createCameraSession({
    isHidden: () => false,
    getUserMedia() { return new Promise((res) => { resolve = res; }); },
  });
  const video = makeVideo();
  const pending = session.attach(video);
  session.pause();
  const track = makeTrack();
  resolve(makeStream(track));
  await pending;
  assert.equal(track.enabled, false);
  assert.equal(track.stops, 0);
  assert.equal(video.srcObject, null);
  await session.attach(video);
  assert.equal(session.stats().calls, 1);
  assert.equal(track.enabled, true);
  assert.equal(video.srcObject.getVideoTracks()[0], track);
});

test('pagehide и долгая скрытая вкладка останавливают дорожки, потом камера берётся заново', async () => {
  const { session, clock, streams, calls, setHidden } = clocked();
  const video = makeVideo();
  await session.attach(video);
  setHidden(true);
  session.noteHidden(true);
  clock.advance(59999);
  assert.equal(streams[0].track.stops, 0);
  assert.equal(calls(), 1);
  clock.advance(1);
  assert.equal(streams[0].track.stops, 1);
  assert.equal(session.isLive(), false);
  await session.attach(video);
  assert.equal(calls(), 2);

  session.pagehide();
  assert.equal(streams[1].track.stops, 1);
  await session.attach(makeVideo());
  assert.equal(calls(), 3);
});

test('возврат раньше 60 секунд не отпускает камеру', async () => {
  const { session, clock, streams, setHidden } = clocked();
  await session.attach(makeVideo());
  setHidden(true);
  session.noteHidden(true);
  clock.advance(10000);
  setHidden(false);
  session.noteHidden(false);
  clock.advance(60000);
  assert.equal(streams[0].track.stops, 0);
  assert.equal(session.isLive(), true);
});

test('таймер скрытия не останавливает камеру, если страница уже видна', async () => {
  const { session, clock, streams, setHidden } = clocked();
  await session.attach(makeVideo());
  setHidden(true);
  session.noteHidden(true);
  setHidden(false);
  clock.advance(60000);
  assert.equal(streams[0].track.stops, 0);
});

test('умершая дорожка запрашивается заново, живая вспышка не открывает второй поток', async () => {
  const { session, streams, calls } = clocked();
  const video = makeVideo();
  await session.attach(video);
  await session.setTorch(true);
  assert.equal(streams[0].track.log.at(-1).advanced[0].torch, true);
  session.pause();
  assert.equal(streams[0].track.log.at(-1).advanced[0].torch, false);
  assert.equal(streams[0].track.stops, 0);
  streams[0].track.readyState = 'ended';
  await session.attach(video);
  assert.equal(calls(), 2);
  assert.equal(streams[0].track.stops, 1);
  assert.equal(session.track(), streams[1].track);
});

async function flush(){
  for(let i=0;i<8;i++) await Promise.resolve();
}

test('приглушённая дорожка не переиспользуется, видео готовится к автозапуску', async () => {
  const { session, streams, calls } = clocked();
  const video = makeVideo();
  const attrs = [];
  video.setAttribute = (name) => { attrs.push(name); };
  await session.attach(video);
  assert.equal(video.muted, true);
  assert.equal(video.playsInline, true);
  assert.equal(video.autoplay, true);
  assert.ok(attrs.includes('autoplay'));
  assert.ok(attrs.includes('playsinline'));
  assert.ok(attrs.includes('muted'));
  streams[0].track.muted = true;
  session.pause();
  await session.attach(video);
  assert.equal(calls(), 2);
  assert.equal(streams[0].track.stops, 1);
  assert.equal(video.srcObject, streams[1]);
  assert.equal(video.muted, true);
});

test('если за 1.5 с нет кадра, поток берётся заново один раз', async () => {
  const { session, clock, streams, calls } = clocked();
  const video = makeVideo();
  video.videoWidth = 0;
  let plays = 0;
  video.play = () => { plays += 1; video.paused = false; return Promise.resolve(); };
  await session.attach(video);
  assert.equal(calls(), 1);
  assert.equal(plays, 1);
  assert.equal(video.srcObject, streams[0]);
  clock.advance(1499);
  await flush();
  assert.equal(calls(), 1);
  clock.advance(1);
  await flush();
  assert.equal(calls(), 2);
  assert.equal(streams[0].track.stops, 1);
  assert.equal(video.srcObject, streams[1]);
  assert.equal(plays, 2);
  clock.advance(5000);
  await flush();
  assert.equal(calls(), 2);
});

test('закрытие до появления кадра не открывает камеру ещё раз', async () => {
  const { session, clock, calls } = clocked();
  const video = makeVideo();
  video.videoWidth = 0;
  await session.attach(video);
  session.pause();
  clock.advance(2000);
  await flush();
  assert.equal(calls(), 1);
  assert.equal(video.srcObject, null);
});

test('play повторяется после loadedmetadata', async () => {
  const { session } = clocked();
  const video = makeVideo();
  video.videoWidth = 64;
  const attrs = [];
  video.setAttribute = (name) => { attrs.push(name); };
  let onMeta = null;
  video.addEventListener = (type, fn) => { if(type==='loadedmetadata') onMeta = fn; };
  let plays = 0;
  video.play = () => {
    plays += 1;
    if(plays===1) return Promise.reject(new Error('play'));
    video.paused = false;
    return Promise.resolve();
  };
  const pending = session.attach(video);
  for(let i=0;i<12 && !onMeta;i++) await Promise.resolve();
  assert.equal(typeof onMeta, 'function');
  onMeta();
  await pending;
  assert.equal(plays, 2);
  assert.equal(video.srcObject.getVideoTracks().length, 1);
  assert.ok(attrs.includes('autoplay'));
  assert.equal(video.muted, true);
  assert.equal(video.playsInline, true);
});

test('play ждёт ненулевой размер видео', async () => {
  const rafs = [];
  let calls = 0;
  const session = createCameraSession({
    isHidden: () => false,
    requestAnimationFrame(fn){ rafs.push(fn); },
    getUserMedia(){
      calls += 1;
      return Promise.resolve(makeStream());
    },
  });
  const video = makeVideo();
  video.clientWidth = 0;
  video.clientHeight = 0;
  video.videoWidth = 10;
  let played = false;
  video.play = () => { played = true; video.paused = false; return Promise.resolve(); };
  const pending = session.attach(video);
  for(let i=0;i<12 && rafs.length===0;i++) await Promise.resolve();
  assert.equal(played, false);
  assert.ok(rafs.length>=1);
  video.clientWidth = 390;
  video.clientHeight = 844;
  while(rafs.length) rafs.shift()();
  await pending;
  assert.equal(played, true);
  assert.equal(calls, 1);
  assert.equal(video.srcObject.getVideoTracks()[0].readyState, 'live');
});

test('ограничения камеры те же, что у быстрого сканера штрихкода', async () => {
  const { session, clock } = clocked();
  await session.attach(makeVideo());
  assert.equal(clock.lastConstraints.audio, false);
  assert.equal(clock.lastConstraints.video.facingMode.ideal, 'environment');
  assert.equal(clock.lastConstraints.video.width.ideal, 1280);
  assert.equal(clock.lastConstraints.video.height.ideal, 720);
});

test('страница не вызывает камеру при запуске и не даёт html5-qrcode открыть свой поток', () => {
  const calls = html.match(/navigator\.mediaDevices\.getUserMedia\s*\(/g) || [];
  assert.equal(calls.length, 1);
  assert.equal(html.includes('barcodeScanner.start'), false);
  assert.equal(html.includes('.start({facingMode'), false);
  assert.match(html, /scanFile\(file, false\)/);
  assert.match(html, /hideMs:60000/);
  assert.match(html, /addEventListener\('pagehide'/);
  const stops = html.match(/\.stop\(\)/g) || [];
  assert.equal(stops.length, 1);
  const init = html.split('/* ============ ИНИЦИАЛИЗАЦИЯ ============ */')[1];
  assert.ok(init);
  assert.equal(init.includes('getUserMedia'), false);
  assert.equal(init.includes('cam.attach'), false);
  assert.equal(init.includes('startBarcodeScanner('), false);
  assert.equal(init.includes('startAddCamera'), false);
  assert.match(html, /data-mode="camera"/);
  assert.match(html, /Штрих-код/);
  assert.equal(html.includes('barcodeScanner.start'), false);
  assert.equal(html.includes("if(document.hidden) stopCam()"), false);
});
