// Тот же POST /api/sync, если проект всё же крутится как Pages Function.
// Боевой деплой — Worker из src/index.js (wrangler deploy): статика + этот API + /api/recognize.
// Авторизация: заголовок X-Family-Key и секрет FAMILY_KEY, не Cloudflare Access.

import { handleSync } from '../../src/sync.js';

export async function onRequestPost(context) {
  return handleSync(context.request, context.env);
}
