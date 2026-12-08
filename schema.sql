-- Общий каталог (products) и одна семейная строка users.email = 'family'.
-- Повторный запуск безопасен.
CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  u INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS users (
  email TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  u INTEGER NOT NULL DEFAULT 0
);
-- Кэш штрихкодов семьи. Не участвует в слиянии дневника.
CREATE TABLE IF NOT EXISTS barcodes (
  code TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  u INTEGER NOT NULL DEFAULT 0
);
