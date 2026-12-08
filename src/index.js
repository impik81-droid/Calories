import { familyAuthorized } from './auth.js';
import { handleBarcode } from './barcode.js';
import { handleSync, json } from './sync.js';
import { loadFoodReference, recognizeImage } from './recognize.js';

const MAX_IMAGE_CHARS = 1_800_000;

function dataUrlFromBody(body) {
  if (!body || typeof body.image !== 'string') return '';
  let b64 = body.image.trim();
  const mime = typeof body.mime === 'string' && /^image\/(jpeg|jpg|png|webp)$/i.test(body.mime)
    ? body.mime.replace('image/jpg', 'image/jpeg')
    : 'image/jpeg';
  if (b64.startsWith('data:')) {
    const comma = b64.indexOf(',');
    if (comma < 0) return '';
    b64 = b64.slice(comma + 1);
  }
  if (!b64 || b64.length > MAX_IMAGE_CHARS) return '';
  if (!/^[A-Za-z0-9+/=\s]+$/.test(b64.slice(0, 200))) return '';
  return `data:${mime};base64,${b64.replace(/\s/g, '')}`;
}

export async function handleRecognize(request, env, aiRun) {
  const auth = await familyAuthorized(request, env);
  if (auth === 'unconfigured') return json({ error: 'family key is not configured' }, 503);
  if (auth !== 'ok') return json({ error: 'auth' }, 401);
  const run = aiRun || (env.AI && ((model, payload) => env.AI.run(model, payload)));
  if (!run) return json({ error: 'AI binding is missing' }, 500);

  const len = Number(request.headers.get('content-length') || 0);
  if (len > 2_000_000) return json({ error: 'image too large' }, 413);
  let text;
  try { text = await request.text(); } catch { return json({ error: 'bad body' }, 400); }
  if (text.length > 2_000_000) return json({ error: 'image too large' }, 413);
  let body;
  try { body = JSON.parse(text); } catch { return json({ error: 'bad json' }, 400); }
  const dataUrl = dataUrlFromBody(body);
  if (!dataUrl) return json({ error: 'image' }, 400);

  try {
    const foods = await loadFoodReference(env);
    const recognized = await recognizeImage(run, dataUrl, foods);
    console.log(JSON.stringify({ level: 'info', path: '/api/recognize', model: recognized.model, items: recognized.items.length }));
    return json(recognized);
  } catch (err) {
    console.log(JSON.stringify({ level: 'error', path: '/api/recognize', message: String(err && err.message || err) }));
    return json({ error: 'recognize failed' }, 502);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/api/sync') {
        if (request.method !== 'POST') return json({ error: 'method' }, 405);
        return await handleSync(request, env);
      }
      if (url.pathname === '/api/recognize') {
        if (request.method !== 'POST') return json({ error: 'method' }, 405);
        return await handleRecognize(request, env);
      }
      if (url.pathname === '/api/barcode') {
        if (request.method !== 'POST') return json({ error: 'method' }, 405);
        return await handleBarcode(request, env);
      }
      if (url.pathname.startsWith('/api/')) return json({ error: 'not found' }, 404);
    } catch (err) {
      console.log(JSON.stringify({
        level: 'error',
        path: url.pathname,
        message: String(err && err.message || err),
      }));
      return json({ error: 'server' }, 500);
    }
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response('not found', { status: 404 });
  },
};
