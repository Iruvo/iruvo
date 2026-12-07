// Hourly counters and per-IP windows kept in D1 (or the sqlite shim in dev).
// bumpMeter is synchronous-looking for callers but runs against the in-process cache first,
// so a single invocation cannot overshoot a cap by racing itself.

const hourBucket = (name) => `${name}:${new Date().toISOString().slice(0, 13)}`;
const cache = new Map();

export function bumpMeter(env, name, cap) {
  const b = hourBucket(name);
  const n = (cache.get(b) || 0) + 1;
  if (cap && n > cap) throw new Error(`${name} budget for this hour is used up`);
  cache.set(b, n);
  // persist without blocking the caller; D1 is the source of truth across invocations
  void env.DB.prepare("INSERT INTO meter (bucket, count) VALUES (?, 1) ON CONFLICT(bucket) DO UPDATE SET count = count + 1").bind(b).run();
}

export async function readMeter(env, name) {
  const b = hourBucket(name);
  const r = await env.DB.prepare("SELECT count FROM meter WHERE bucket = ?").bind(b).first();
  cache.set(b, Math.max(cache.get(b) || 0, r?.count || 0));
  return cache.get(b);
}

/** Fixed-window limiter. Returns true when the call is allowed. */
export async function rateLimit(env, bucketName, key, max, windowMs) {
  const bucket = `${bucketName}:${key}`;
  const now = Date.now();
  const row = await env.DB.prepare("SELECT count, window_start FROM rate WHERE bucket = ?").bind(bucket).first();
  if (!row || now - row.window_start > windowMs) {
    await env.DB.prepare("INSERT INTO rate (bucket, count, window_start) VALUES (?, 1, ?) ON CONFLICT(bucket) DO UPDATE SET count = 1, window_start = excluded.window_start").bind(bucket, now).run();
    return true;
  }
  if (row.count >= max) return false;
  await env.DB.prepare("UPDATE rate SET count = count + 1 WHERE bucket = ?").bind(bucket).run();
  return true;
}

export async function sumLastHours(env, name, hours) {
  const out = [];
  for (let i = 0; i < hours; i++) out.push(`${name}:${new Date(Date.now() - i * 3600_000).toISOString().slice(0, 13)}`);
  const { results } = await env.DB.prepare(`SELECT COALESCE(SUM(count),0) AS n FROM meter WHERE bucket IN (${out.map(() => "?").join(",")})`).bind(...out).all();
  return results[0]?.n || 0;
}
