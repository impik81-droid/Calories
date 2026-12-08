// Сравнение ключа семьи без утечки длины и без раннего выхода по байтам.
export async function timingSafeEqual(provided, expected) {
  const encoder = new TextEncoder();
  const [providedHash, expectedHash] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(String(provided))),
    crypto.subtle.digest('SHA-256', encoder.encode(String(expected))),
  ]);
  if (typeof crypto.subtle.timingSafeEqual === 'function') {
    return crypto.subtle.timingSafeEqual(providedHash, expectedHash);
  }
  // Node без этой функции в subtle. На Workers используется ветка выше.
  const a = new Uint8Array(providedHash);
  const b = new Uint8Array(expectedHash);
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) diff |= (a[i] || 0) ^ (b[i] || 0);
  return diff === 0;
}

// 'ok' | 'unauthorized' | 'unconfigured'
export async function familyAuthorized(request, env) {
  const expected = env && typeof env.FAMILY_KEY === 'string' ? env.FAMILY_KEY : '';
  if (!expected) return 'unconfigured';
  const provided = request.headers.get('X-Family-Key') || '';
  if (!provided) return 'unauthorized';
  const ok = await timingSafeEqual(provided, expected);
  return ok ? 'ok' : 'unauthorized';
}
