import { familyAuthorized } from './auth.js';
import { mergeUser } from './merge.js';

const FAMILY_ID = 'family';
const MAX_PRODUCTS = 3000;
const MAX_USER_CHARS = 1_800_000;

export function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function changes(result) {
  const n = result && result.meta && result.meta.changes;
  return Number(n) || 0;
}

async function readUser(env) {
  const row = await env.DB.prepare('SELECT data, u FROM users WHERE email = ?1').bind(FAMILY_ID).first();
  if (!row) return { user: null, u: 0 };
  let user = null;
  try { user = JSON.parse(row.data); } catch { user = null; }
  return { user, u: Number(row.u) || 0 };
}

async function writeUser(env, data, prevU, nextU) {
  if (!prevU) {
    const inserted = await env.DB.prepare(
      `INSERT INTO users (email, data, u) VALUES (?1, ?2, ?3)
       ON CONFLICT(email) DO NOTHING`
    ).bind(FAMILY_ID, data, nextU).run();
    return changes(inserted) > 0;
  }
  const updated = await env.DB.prepare(
    'UPDATE users SET data = ?1, u = ?2 WHERE email = ?3 AND u = ?4'
  ).bind(data, nextU, FAMILY_ID, prevU).run();
  return changes(updated) > 0;
}

export async function handleSync(request, env) {
  const auth = await familyAuthorized(request, env);
  if (auth === 'unconfigured') return json({ error: 'family key is not configured' }, 503);
  if (auth !== 'ok') return json({ error: 'auth' }, 401);
  if (!env.DB) return json({ error: 'D1 binding DB is missing' }, 500);

  const len = Number(request.headers.get('content-length') || 0);
  if (len > 2_500_000) return json({ error: 'body too large' }, 413);
  let text;
  try { text = await request.text(); } catch { return json({ error: 'bad body' }, 400); }
  if (text.length > 2_500_000) return json({ error: 'body too large' }, 413);
  let body;
  try { body = JSON.parse(text); } catch { return json({ error: 'bad json' }, 400); }
  if (!body || typeof body !== 'object') return json({ error: 'bad json' }, 400);

  const upsert = env.DB.prepare(
    `INSERT INTO products (id, data, u, deleted) VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT(id) DO UPDATE SET data = excluded.data, u = excluded.u, deleted = excluded.deleted
     WHERE excluded.u > products.u`
  );
  const stmts = [];
  const products = Array.isArray(body.products) ? body.products.slice(0, MAX_PRODUCTS) : [];
  for (const p of products) {
    if (!p || typeof p.id !== 'string' || p.id.length > 80) continue;
    const { u, ...rest } = p;
    stmts.push(upsert.bind(p.id, JSON.stringify(rest), Number(u) || 0, 0));
  }
  const tomb = Array.isArray(body.tomb) ? body.tomb.slice(0, MAX_PRODUCTS) : [];
  for (const t of tomb) {
    if (!t || typeof t.id !== 'string' || t.id.length > 80) continue;
    stmts.push(upsert.bind(t.id, '{}', Number(t.u) || Date.now(), 1));
  }
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));

  const clientUser = body.user && typeof body.user === 'object' ? body.user : {};
  let merged = null;
  let userU = 0;
  for (let attempt = 0; attempt < 4; attempt++) {
    const current = await readUser(env);
    merged = mergeUser(current.user, clientUser);
    const str = JSON.stringify(merged);
    if (str.length > MAX_USER_CHARS) return json({ error: 'user data too large' }, 413);
    userU = Math.max(current.u, Number(body.userU) || 0, Date.now());
    const wrote = await writeUser(env, str, current.u, userU);
    if (wrote) break;
    if (attempt === 3) return json({ error: 'sync conflict, retry' }, 409);
  }

  const { results } = await env.DB.prepare('SELECT id, data, u, deleted FROM products').all();
  console.log(JSON.stringify({
    level: 'info',
    path: '/api/sync',
    products: products.length,
    tombs: tomb.length,
    diary: merged.diary.length,
    profiles: merged.profiles.length,
  }));
  return json({ email: 'семья', products: results || [], user: merged, userU });
}
