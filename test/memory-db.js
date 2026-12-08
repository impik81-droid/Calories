// Минимальный D1 для тестов синка: только те запросы, которые шлёт src/sync.js.
export function createMemoryDb() {
  const products = new Map();
  const users = new Map();

  function apply(sql, params) {
    const q = sql.replace(/\s+/g, ' ').trim();
    if (q.startsWith('INSERT INTO products')) {
      const [id, data, u, deleted] = params;
      const prev = products.get(id);
      const uu = Number(u) || 0;
      if (!prev || uu > prev.u) products.set(id, { id, data, u: uu, deleted: Number(deleted) || 0 });
      return { meta: { changes: 1 } };
    }
    if (q.startsWith('INSERT INTO users')) {
      const [email, data, u] = params;
      if (users.has(email)) return { meta: { changes: 0 } };
      users.set(email, { data, u: Number(u) || 0 });
      return { meta: { changes: 1 } };
    }
    if (q.startsWith('UPDATE users')) {
      const [data, u, email, prevU] = params;
      const row = users.get(email);
      if (!row || row.u !== Number(prevU)) return { meta: { changes: 0 } };
      users.set(email, { data, u: Number(u) || 0 });
      return { meta: { changes: 1 } };
    }
    throw new Error('unexpected run: ' + q);
  }

  function prepare(sql) {
    const make = (params) => ({
      bind(...args) { return make(params.concat(args)); },
      async run() { return apply(sql, params); },
      async first() {
        const q = sql.replace(/\s+/g, ' ').trim();
        if (!q.startsWith('SELECT data, u FROM users')) throw new Error(q);
        const row = users.get(params[0]);
        return row ? { data: row.data, u: row.u } : null;
      },
      async all() {
        const q = sql.replace(/\s+/g, ' ').trim();
        if (!q.startsWith('SELECT id, data, u, deleted FROM products')) throw new Error(q);
        return { results: [...products.values()] };
      },
    });
    return make([]);
  }

  return {
    prepare,
    async batch(stmts) {
      for (const stmt of stmts) await stmt.run();
    },
    _users: users,
    _products: products,
  };
}
