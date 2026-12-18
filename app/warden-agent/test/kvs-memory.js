/**
 * An in-memory stand-in for @forge/kvs with the three behaviours Warden depends on: ordered
 * "begins with" queries, FAIL_IF_EXISTS that lets exactly one caller win, and calls that really
 * are asynchronous, so racing writers interleave.
 */
export const db = new Map();

/** Yields to the event loop one to three times, so that concurrent callers take turns in a varying order. */
const tick = async () => {
  for (let hops = 1 + Math.floor(Math.random() * 3); hops > 0; hops -= 1) await new Promise((resolve) => setImmediate(resolve));
};
const copy = (v) => (v === undefined ? undefined : structuredClone(v));

export const WhereConditions = { beginsWith: (prefix) => ({ prefix }) };

export const kvs = {
  async get(key) {
    await tick();
    return copy(db.get(key));
  },
  async set(key, value, options) {
    await tick();
    if (options?.keyPolicy === "FAIL_IF_EXISTS" && db.has(key)) throw Object.assign(new Error("Key already exists"), { code: "KEY_ALREADY_EXISTS" });
    db.set(key, copy(value));
  },
  async delete(key) {
    await tick();
    db.delete(key);
  },
  query() {
    const q = { prefix: "", max: 10, from: 0 };
    const chain = {
      where: (_field, condition) => ((q.prefix = condition.prefix), chain),
      limit: (n) => ((q.max = n), chain),
      cursor: (c) => ((q.from = Number(c)), chain),
      async getMany() {
        await tick();
        const keys = [...db.keys()].filter((k) => k.startsWith(q.prefix)).sort();
        const page = keys.slice(q.from, q.from + q.max);
        return { results: page.map((key) => ({ key, value: copy(db.get(key)) })), nextCursor: keys.length > q.from + q.max ? String(q.from + q.max) : undefined };
      },
    };
    return chain;
  },
};
