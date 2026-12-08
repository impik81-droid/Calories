import { familyAuthorized } from './auth.js';
import { json } from './sync.js';

export function barcodeDigits(code) {
  return String(code ?? '').replace(/\D/g, '').slice(0, 20);
}

function cleanProduct(product) {
  if (!product || typeof product !== 'object') return null;
  const name = String(product.name || '').trim().slice(0, 120);
  if (!name) return null;
  const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(n * 10) / 10 : 0;
  };
  return {
    name,
    brand: String(product.brand || '').trim().slice(0, 80),
    category: String(product.category || '').trim().slice(0, 40),
    k: num(product.k),
    p: num(product.p),
    f: num(product.f),
    c: num(product.c),
  };
}

export async function handleBarcode(request, env) {
  const auth = await familyAuthorized(request, env);
  if (auth === 'unconfigured') return json({ error: 'family key is not configured' }, 503);
  if (auth !== 'ok') return json({ error: 'auth' }, 401);
  if (!env.DB) return json({ error: 'D1 binding DB is missing' }, 500);

  let body;
  try { body = await request.json(); } catch { return json({ error: 'bad json' }, 400); }
  const code = barcodeDigits(body && body.code);
  if (!code || code.length < 6) return json({ error: 'code' }, 400);

  const product = cleanProduct(body && body.product);
  if (product) {
    try {
      await env.DB.prepare(
        `INSERT INTO barcodes (code, data, u) VALUES (?1, ?2, ?3)
         ON CONFLICT(code) DO UPDATE SET data = excluded.data, u = excluded.u
         WHERE excluded.u >= barcodes.u`
      ).bind(code, JSON.stringify(product), Date.now()).run();
      return json({ ok: true, code });
    } catch (err) {
      console.log(JSON.stringify({ level: 'error', path: '/api/barcode', op: 'store', message: String(err && err.message || err) }));
      return json({ ok: false, stored: false });
    }
  }

  try {
    const row = await env.DB.prepare('SELECT data, u FROM barcodes WHERE code = ?1').bind(code).first();
    if (!row) return json({ hit: false });
    let parsed = null;
    try { parsed = JSON.parse(row.data); } catch { parsed = null; }
    if (!parsed) return json({ hit: false });
    return json({ hit: true, product: parsed, u: row.u });
  } catch (err) {
    console.log(JSON.stringify({ level: 'error', path: '/api/barcode', op: 'read', message: String(err && err.message || err) }));
    return json({ hit: false });
  }
}
