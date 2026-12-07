import { STATUS_NAMES, num } from "./config.js";
import { OPERATOR_IDX, activeTraders, houseAgents } from "./agents.js";
import { availableVendors } from "./llm.js";
import { TERMINAL, createDeal, janitor, runDeal, stepDeal } from "./deals.js";
import { PRESETS } from "./tasks.js";
import { rateLimit, readMeter } from "./meter.js";
import { short } from "./util.js";

export const caps = (env) => ({
  dealsPerHour: num(env.CAP_DEALS_PER_HOUR, 12),
  llmPerHour: num(env.CAP_LLM_PER_HOUR, 120),
  tryPerDay: num(env.CAP_TRY_PER_DAY, 40),
  tryPerIpPerDay: num(env.CAP_TRY_PER_IP_DAY, 5),
  maxActive: num(env.CAP_ACTIVE, 3),
});

export const customEnabled = (env) => String(env.ALLOW_CUSTOM ?? "") === "1" || availableVendors(env).length >= 3;

export const houseEnabled = (env) => String(env.HOUSE_ENABLED ?? "0") === "1";

const pickOf = (arr) => arr[Math.floor(Math.random() * arr.length)];

async function getState(env, key) {
  const r = await env.DB.prepare("SELECT value FROM state WHERE key = ?").bind(key).first();
  return r?.value ?? null;
}
export async function setState(env, key, value) {
  await env.DB.prepare("INSERT INTO state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").bind(key, value, Date.now()).run();
}
export const clearState = (env, key) => env.DB.prepare("DELETE FROM state WHERE key = ?").bind(key).run();
export const getPaused = (env) => getState(env, "house_paused");

async function dealsSince(env, kinds, sinceMs) {
  const r = await env.DB.prepare(`SELECT COUNT(*) AS n FROM deals WHERE kind IN (${kinds.map(() => "?").join(",")}) AND created_at > ?`).bind(...kinds, sinceMs).first();
  return r.n;
}

export async function activeCount(env) {
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM deals WHERE status NOT IN ('no_deal','completed','rejected','refunded','failed')").first();
  return r.n;
}

export function pickPair(env, chain) {
  const t = activeTraders(env, chain);
  if (t.length < 2) return null;
  const client = pickOf(t);
  const provider = pickOf(t.filter((a) => a.idx !== client.idx));
  return { client, provider };
}

/** Starts one house deal if every cap allows. Returns the deal id or a reason string. */
export async function spawnHouseDeal(env, ctx, { force = false } = {}) {
  const c = ctx.caps;
  if (!force && !houseEnabled(env)) return { skipped: "house disabled" };
  if (await getPaused(env)) return { skipped: "paused: " + (await getPaused(env)) };
  const pair = pickPair(env, ctx.chain);
  if (!pair) return { skipped: "fewer than two vendors have keys" };
  if ((await dealsSince(env, ["house"], Date.now() - 3600_000)) >= c.dealsPerHour) return { skipped: "hourly deal cap" };
  if ((await readMeter(env, "llm")) > c.llmPerHour - 12) return { skipped: "hourly LLM cap" };
  if ((await activeCount(env)) >= c.maxActive) return { skipped: "enough deals in flight" };
  if (!force) {
    const last = await env.DB.prepare("SELECT MAX(created_at) AS t FROM deals WHERE kind = 'house'").first();
    if (last?.t && Date.now() - last.t < (3600_000 / c.dealsPerHour) * 0.9) return { skipped: "spacing" };
  }
  // The operator wallet pays gas for create/fund/settle (~0.000018 ETH per deal). Stop before it runs dry
  // instead of starting deals that would fail halfway.
  if (!force && (await ctx.chain.ethBalance(ctx.chain.accountAddress(OPERATOR_IDX))) < LOW_GAS_WEI) return { skipped: "operator wallet is low on gas, top it up" };
  const id = await createDeal(env, ctx, { kind: "house", taskType: pickTask(pair.provider), ...pair });
  return { id };
}

const LOW_GAS_WEI = 60_000_000_000_000n; // 0.00006 ETH, about three deals

/**
 * House deals are matched to what the provider model can do: the open Llama model is hired mostly for
 * decoding work and less for long arithmetic or list tasks it often gets wrong, so the feed reflects real
 * work being delivered. Every task is still verified by the same deterministic check.
 */
export function pickTask(provider) {
  const pool = provider?.vendor === "meta" ? ["usdg-supply", "usdg-supply", "usdg-supply", "address-dedupe", "csv-total"] : PRESETS;
  return pickOf(pool);
}

/** Visitor-triggered deal. Throws {status, code, message} for caps. */
export async function startTry(env, ctx, { preset, custom, ip }) {
  const c = ctx.caps;
  const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
  if (await getPaused(env)) throw fail(503, "unavailable", "The house wallets are being refilled, try again soon.");
  if (!preset && !custom) throw fail(400, "bad_request", "send a preset or a custom task");
  if (preset && !PRESETS.includes(preset)) throw fail(400, "bad_request", `preset must be one of ${PRESETS.join(", ")}`);
  if (custom != null && !customEnabled(env)) throw fail(400, "unavailable", "Free-text tasks are switched off until a third model vendor is connected. Try one of the three preset tasks.");
  if (custom != null && short(custom, 400).length < 8) throw fail(400, "bad_request", "custom task is too short");
  const pair = pickPair(env, ctx.chain);
  if (!pair) throw fail(503, "unavailable", "Not enough model vendors are connected right now.");
  const ipHash = await hashIp(env, ip);
  if (!(await rateLimit(env, "try-ip", ipHash, c.tryPerIpPerDay, 86_400_000))) throw fail(429, "rate_limited", "Daily limit for this connection reached, try again tomorrow.");
  if ((await dealsSince(env, ["try"], Date.now() - 86_400_000)) >= c.tryPerDay) throw fail(429, "cap", "Today's free tries for everyone are used up. Come back tomorrow, or read the live feed.");
  if ((await readMeter(env, "llm")) > c.llmPerHour - 12) throw fail(429, "cap", "The agents are busy this hour, try again in a few minutes.");
  return createDeal(env, ctx, { kind: "try", taskType: preset || "custom", custom, ipHash, ...pair });
}

export async function hashIp(env, ip) {
  const data = new TextEncoder().encode(`${env.IP_SALT || "iruvo"}:${ip || "unknown"}`);
  const buf = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(buf).slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------------------------------------------------------------------------- external indexer

const EXT_STATUS = ["created", "funded", "submitted", "completed", "rejected", "refunded"];
const shortAddr = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** Mirrors jobs created by other wallets into the feed by reading jobs(id). Public RPCs cap getLogs, so we do not use logs. */
export async function indexExternal(env, ctx, { maxPerTick = 25 } = {}) {
  const { chain } = ctx;
  const count = await chain.jobCount();
  const last = Number((await getState(env, "indexed_job")) || 0);
  const house = new Set(houseAgents(env, chain).map((a) => a.address.toLowerCase()));
  let done = 0, cursor = last;
  for (let id = last + 1; id <= count && done < maxPerTick; id++, done++) {
    const known = await env.DB.prepare("SELECT 1 AS x FROM deals WHERE job_id = ?").bind(id).first();
    cursor = id;
    if (known) continue;
    const j = await chain.job(id);
    if (house.has(j.client.toLowerCase())) { cursor = id - 1; break; } // ours, the house flow will link it, look again next tick
    const t = Date.now();
    const mk = (address, agentId, role) => JSON.stringify({ agentId: Number(agentId) || null, name: shortAddr(address), vendor: "external", model: "unknown", address, house: false, role });
    await env.DB.prepare(`INSERT OR IGNORE INTO deals (id, kind, status, job_id, task_type, task_title, task_summary, client_json, provider_json, evaluator_kind, evaluator_json, budget_raw, review_min, expired_at, description, transcript_hash, terms_hash, onchain_state, onchain_checked_at, created_at, updated_at, settled_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(`x_${id}`, "external", EXT_STATUS[j.status], id, "external", short(j.description, 70) || "External treaty", short(j.description, 240), mk(j.client, j.clientAgentId, "client"), mk(j.provider, j.providerAgentId, "provider"),
        "agent", JSON.stringify({ name: shortAddr(j.evaluator), address: j.evaluator }), j.budget.toString(), Math.round(j.reviewWindow / 60), j.expiredAt, j.description, j.transcriptHash, j.termsHash, j.state, t, t, t, j.status >= 3 ? t : null).run();
  }
  await setState(env, "indexed_job", String(cursor));
  // refresh open external deals
  const { results } = await env.DB.prepare("SELECT id, job_id, status FROM deals WHERE kind = 'external' AND status NOT IN ('completed','rejected','refunded') LIMIT 25").all();
  for (const r of results) {
    const j = await chain.job(r.job_id);
    const st = EXT_STATUS[j.status];
    if (st !== r.status) await env.DB.prepare("UPDATE deals SET status = ?, onchain_state = ?, onchain_checked_at = ?, updated_at = ?, settled_at = ? WHERE id = ?").bind(st, j.state, Date.now(), Date.now(), j.status >= 3 ? Date.now() : null, r.id).run();
  }
  return { indexed: cursor, count };
}

// ---------------------------------------------------------------------------- cron tick

export async function tick(env, ctx) {
  const out = { janitor: [], advanced: [], spawned: null };
  out.janitor = await janitor(env, ctx);
  const { results } = await env.DB.prepare("SELECT id FROM deals WHERE status NOT IN ('no_deal','completed','rejected','refunded','failed') AND kind != 'external' ORDER BY created_at LIMIT 6").all();
  for (const r of results) {
    const row = await runDeal(env, ctx, r.id, 20_000);
    if (row) out.advanced.push({ id: r.id, status: row.status });
  }
  try { out.spawned = await spawnHouseDeal(env, ctx); } catch (e) { out.spawned = { error: e.message }; }
  if (out.spawned?.id) {
    const row = await runDeal(env, ctx, out.spawned.id, 25_000);
    out.spawned.status = row?.status;
  }
  try { out.index = await indexExternal(env, ctx); } catch (e) { out.index = { error: e.message }; }
  return out;
}

export { TERMINAL, stepDeal, STATUS_NAMES };
