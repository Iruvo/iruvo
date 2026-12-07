import { EXPLORER, STATUS_NAMES, ZERO, addresses, num } from "./config.js";
import { OPERATOR_IDX, JUDGE_IDX, agentShape, houseAgents } from "./agents.js";
import { availableVendors } from "./llm.js";
import { negotiate } from "./negotiate.js";
import { doWork, evaluate, makeTask, bounds } from "./tasks.js";
import { formatUsdg, hashJson, hashText, newId, nowIso, parseUsdg, short } from "./util.js";
import { bumpMeter } from "./meter.js";

export const TERMINAL = new Set(["no_deal", "completed", "rejected", "refunded", "failed"]);
const secs = () => Math.floor(Date.now() / 1000);
const changes = (r) => r?.changes ?? r?.meta?.changes ?? 0;

// ---------------------------------------------------------------------------- db helpers

export async function getRow(env, id) {
  return env.DB.prepare("SELECT * FROM deals WHERE id = ?").bind(id).first();
}

export async function update(env, id, fields) {
  const keys = Object.keys(fields);
  const sql = `UPDATE deals SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`;
  await env.DB.prepare(sql).bind(...keys.map((k) => fields[k]), Date.now(), id).run();
}

async function addTx(env, id, step, hash) {
  const r = await env.DB.prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM txs WHERE deal_id = ?").bind(id).first();
  await env.DB.prepare("INSERT INTO txs (deal_id, seq, step, hash, at) VALUES (?, ?, ?, ?, ?)").bind(id, r.n, step, hash, Date.now()).run();
}

async function saveMessages(env, id, messages) {
  let seq = 0;
  for (const m of messages) {
    await env.DB.prepare("INSERT OR REPLACE INTO messages (deal_id, seq, round, from_role, type, price, deadline_min, review_min, note, vendor, model, at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind(id, ++seq, m.round, m.from, m.type, m.offer?.price ?? null, m.offer?.deadlineMinutes ?? null, m.offer?.reviewWindowMinutes ?? null, m.note || "", m.vendor, m.model, m.at).run();
  }
}

export async function transcript(env, id) {
  const { results } = await env.DB.prepare("SELECT * FROM messages WHERE deal_id = ? ORDER BY seq").bind(id).all();
  return results.map((m) => ({
    round: m.round, from: m.from_role, type: m.type,
    offer: m.price == null ? null : { price: m.price, deadlineMinutes: m.deadline_min, reviewWindowMinutes: m.review_min },
    note: m.note || "", vendor: m.vendor, model: m.model, at: m.at,
  }));
}

// ---------------------------------------------------------------------------- creation

/** Creates a deal row in `negotiating`. Agents come from the house roster. */
export async function createDeal(env, ctx, { kind, taskType, custom, client, provider, ipHash = null }) {
  const task = await makeTask(taskType, { custom, ctx: { chain: ctx.chain, supplyFixture: ctx.supplyFixture } });
  const judge = task.evaluatorKind === "llm-judge";
  const roster = houseAgents(env, ctx.chain);
  const evaluator = roster.find((a) => a.idx === (judge ? JUDGE_IDX : OPERATOR_IDX));
  const id = newId();
  const t = Date.now();
  await env.DB.prepare(`INSERT INTO deals (id, kind, status, task_type, task_title, task_summary, task_input, task_instruction, task_seed, client_idx, provider_idx, client_json, provider_json, evaluator_kind, evaluator_idx, evaluator_json, ip_hash, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(id, kind, "negotiating", task.type, task.title, task.summary, task.input, task.instruction, task.seed, client.idx, provider.idx,
      JSON.stringify(agentShape(client)), JSON.stringify(agentShape(provider)), task.evaluatorKind, evaluator.idx, JSON.stringify(agentShape(evaluator)), ipHash, t, t).run();
  return id;
}

const taskOf = (row) => ({ type: row.task_type, title: row.task_title, summary: row.task_summary, input: row.task_input, instruction: row.task_instruction, seed: row.task_seed, evaluatorKind: row.evaluator_kind });
const agentOf = (json, idx) => ({ ...JSON.parse(json), idx });

function describe(row, price) {
  const how = row.evaluator_kind === "auto" ? "deterministic exact-match check" : "LLM judge";
  return short(`${row.task_type}: ${row.task_summary} Accept: ${how}. Price ${price} USDG, deliver within ${row.deadline_min} min.`, 279);
}

// ---------------------------------------------------------------------------- state machine

async function fail(env, id, reason, status = "failed") {
  await update(env, id, { status, fail_reason: short(reason, 300), settled_at: Date.now(), locked_until: 0 });
}

async function syncOnchain(env, ctx, row) {
  if (row.job_id == null) return null;
  const j = await ctx.chain.job(row.job_id);
  await update(env, row.id, { onchain_state: j.state, onchain_checked_at: Date.now() });
  return j;
}

const steps = {
  async negotiating(env, ctx, row) {
    const client = agentOf(row.client_json, row.client_idx), provider = agentOf(row.provider_json, row.provider_idx);
    const task = taskOf(row);
    let res;
    try {
      res = await negotiate(env, { task, client, provider, seed: row.task_seed, onLlm: (v) => bumpMeter(env, "llm", ctx.caps.llmPerHour) });
    } catch (e) {
      return fail(env, row.id, `negotiation failed: ${e.message}`);
    }
    await saveMessages(env, row.id, res.messages);
    if (res.outcome !== "agreed") {
      return update(env, row.id, { status: "no_deal", rounds: res.rounds, settled_at: Date.now(), fail_reason: "no agreement within the round limit" });
    }
    const a = res.agreed;
    const description = describeFrom(row, a);
    await update(env, row.id, {
      status: "agreed", rounds: res.rounds,
      budget_raw: parseUsdg(a.price).toString(), deadline_min: a.deadlineMinutes, review_min: a.reviewWindowMinutes,
      description, description_hash: hashText(description), transcript_hash: hashJson(await transcript(env, row.id)),
    });
  },

  async agreed(env, ctx, row) {
    const { chain } = ctx;
    const client = agentOf(row.client_json, row.client_idx), provider = agentOf(row.provider_json, row.provider_idx), evaluator = agentOf(row.evaluator_json, row.evaluator_idx);
    const budget = BigInt(row.budget_raw);
    const [usdg, ethP, ethO] = await Promise.all([chain.usdgBalance(client.address), chain.ethBalance(provider.address), chain.ethBalance(chain.accountAddress(OPERATOR_IDX))]);
    if (usdg < budget) { await env.DB.prepare("INSERT OR REPLACE INTO state (key,value,updated_at) VALUES ('house_paused', ?, ?)").bind(`${client.name} has ${formatUsdg(usdg)} USDG, needs ${formatUsdg(budget)}`, Date.now()).run(); return fail(env, row.id, "house wallet is underfunded in USDG"); }
    if (ethP < 10_000_000_000n || ethO < 10_000_000_000n) return fail(env, row.id, "house wallet is out of gas money");

    const expiredAt = BigInt((await chain.blockTimestamp()) + row.deadline_min * 60);
    const terms = {
      client: client.address, provider: provider.address, evaluator: evaluator.address,
      budget, expiredAt, reviewWindow: BigInt(row.review_min * 60),
      clientAgentId: BigInt(client.agentId ?? 0), providerAgentId: BigInt(provider.agentId ?? 0),
      descriptionHash: row.description_hash, transcriptHash: row.transcript_hash,
      nonce: BigInt("0x" + Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("")),
    };
    const digest = await chain.digest(terms);
    const existing = await chain.jobOfTerms(digest);
    if (existing) return update(env, row.id, { status: "created", job_id: existing, terms_hash: digest, expired_at: Number(expiredAt) });
    const [clientSig, providerSig] = await Promise.all([chain.signTreaty(client.idx, terms), chain.signTreaty(provider.idx, terms)]);
    const { hash, jobId } = await chain.createTreaty(OPERATOR_IDX, terms, row.description, clientSig, providerSig);
    await addTx(env, row.id, "create", hash);
    await update(env, row.id, {
      status: "created", job_id: jobId, terms_hash: digest, expired_at: Number(expiredAt),
      terms_json: JSON.stringify(Object.fromEntries(Object.entries(terms).map(([k, v]) => [k, typeof v === "bigint" ? v.toString() : v]))),
      client_sig: clientSig, provider_sig: providerSig,
    });
  },

  async created(env, ctx, row) {
    const { chain } = ctx;
    const j = await syncOnchain(env, ctx, row);
    if (j.status === 1) return update(env, row.id, { status: "funded" });
    if (j.status !== 0) return fail(env, row.id, `unexpected onchain state ${j.state}`);
    const nowT = await chain.blockTimestamp();
    if (nowT >= j.expiredAt) return fail(env, row.id, "expired before it was funded");
    const client = agentOf(row.client_json, row.client_idx);
    const nonce = "0x" + Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");
    const auth = { validAfter: 0n, validBefore: BigInt(nowT + 600), nonce };
    const sig = await chain.signReceiveAuth(client.idx, { to: chain.addresses.treaty, value: j.budget, ...auth });
    const { hash } = await chain.fund(OPERATOR_IDX, row.job_id, j.budget, { ...auth, ...sig });
    await addTx(env, row.id, "fund", hash);
    await update(env, row.id, { status: "funded", onchain_state: "Funded", onchain_checked_at: Date.now() });
  },

  async funded(env, ctx, row) {
    const { chain } = ctx;
    const j = await syncOnchain(env, ctx, row);
    if (j.status === 2) return update(env, row.id, { status: "submitted" });
    if (j.status !== 1) return fail(env, row.id, `unexpected onchain state ${j.state}`);
    if ((await chain.blockTimestamp()) >= j.expiredAt) return; // the janitor refunds after expiry
    const provider = agentOf(row.provider_json, row.provider_idx);
    let deliverable;
    try {
      bumpMeter(env, "llm", ctx.caps.llmPerHour);
      deliverable = await doWork(env, provider, taskOf(row));
    } catch (e) {
      await update(env, row.id, { fail_reason: short(`provider could not deliver: ${e.message}`, 300) });
      return; // no delivery, the escrow refunds itself after expiry
    }
    const hash = hashJson(deliverable);
    const tx = await chain.submit(provider.idx, row.job_id, hash);
    await addTx(env, row.id, "submit", tx.hash);
    await update(env, row.id, { status: "submitted", deliverable_json: JSON.stringify(deliverable), deliverable_hash: hash, onchain_state: "Submitted", onchain_checked_at: Date.now() });
  },

  async submitted(env, ctx, row) {
    const { chain } = ctx;
    const j = await syncOnchain(env, ctx, row);
    if (j.status === 3) return update(env, row.id, { status: "completed", settled_at: Date.now() });
    if (j.status === 4) return update(env, row.id, { status: "rejected", settled_at: Date.now() });
    if (j.status !== 2) return fail(env, row.id, `unexpected onchain state ${j.state}`);
    const task = taskOf(row);
    const deliverable = JSON.parse(row.deliverable_json);
    const evalIdx = row.evaluator_idx;
    let verdict;
    try {
      let judgeVendor;
      if (task.evaluatorKind === "llm-judge") {
        const prefer = ["openai", "anthropic", "google", "meta"].filter((v) => availableVendors(env).includes(v));
        judgeVendor = prefer.find((v) => v !== agentOf(row.provider_json, row.provider_idx).vendor && v !== agentOf(row.client_json, row.client_idx).vendor) || prefer[0];
        bumpMeter(env, "llm", ctx.caps.llmPerHour);
      }
      verdict = await evaluate(env, task, deliverable, { judgeVendor });
    } catch (e) {
      // evaluator is down: after the review window anyone can release to the provider, the janitor does that
      await update(env, row.id, { fail_reason: short(`evaluation error: ${e.message}`, 300) });
      return;
    }
    const reason = hashJson({ by: verdict.by, ok: verdict.ok, reason: verdict.reason, checks: verdict.checks, deliverable: row.deliverable_hash });
    const tx = verdict.ok ? await chain.complete(evalIdx, row.job_id, reason) : await chain.reject(evalIdx, row.job_id, reason);
    await addTx(env, row.id, verdict.ok ? "complete" : "reject", tx.hash);
    await update(env, row.id, {
      status: verdict.ok ? "completed" : "rejected", settled_at: Date.now(),
      verdict_json: JSON.stringify({ by: verdict.by, ok: verdict.ok, reason: verdict.reason, checks: verdict.checks }),
      onchain_state: verdict.ok ? "Completed" : "Rejected", onchain_checked_at: Date.now(),
    });
  },
};

function describeFrom(row, a) {
  return describe({ ...row, deadline_min: a.deadlineMinutes }, a.price);
}

const ORDER = ["negotiating", "agreed", "created", "funded", "submitted"];

/** Takes a lock, performs exactly one step, releases the lock. Returns the fresh row or null if locked. */
export async function stepDeal(env, ctx, id) {
  const now = Date.now();
  const res = await env.DB.prepare("UPDATE deals SET locked_until = ? WHERE id = ? AND locked_until < ? AND status NOT IN ('no_deal','completed','rejected','refunded','failed')").bind(now + 120_000, id, now).run();
  if (!changes(res)) return null;
  try {
    const row = await getRow(env, id);
    if (steps[row.status]) await steps[row.status](env, ctx, row);
  } catch (e) {
    console.error("step error", id, e.message);
    await update(env, id, { fail_reason: short(`step error: ${e.message}`, 300) });
  } finally {
    await env.DB.prepare("UPDATE deals SET locked_until = 0 WHERE id = ?").bind(id).run();
  }
  return getRow(env, id);
}

/** Runs steps back to back until the deal is terminal, stalls, or the time budget is used. */
export async function runDeal(env, ctx, id, budgetMs = 25_000) {
  const end = Date.now() + budgetMs;
  let prev = null;
  while (Date.now() < end) {
    const row = await stepDeal(env, ctx, id);
    if (!row || TERMINAL.has(row.status)) return row;
    const sig = row.status;
    if (sig === prev) return row; // no progress this step (waiting for expiry or a retry on the next tick)
    prev = sig;
  }
  return getRow(env, id);
}

/** Refunds expired escrows and releases silent-evaluator deals. Safe to call every tick. */
export async function janitor(env, ctx) {
  const { results } = await env.DB.prepare("SELECT * FROM deals WHERE status IN ('created','funded','submitted') AND job_id IS NOT NULL").all();
  const out = [];
  for (const row of results) {
    try {
      const j = await ctx.chain.job(row.job_id);
      const t = await ctx.chain.blockTimestamp();
      if (row.status === "created" && j.status === 0 && t >= j.expiredAt) {
        await fail(env, row.id, "expired before it was funded");
        out.push({ id: row.id, did: "abandoned" });
      } else if ((j.status === 1 || (j.status === 2 && j.reviewWindow === 0)) && t >= j.expiredAt) {
        const tx = await ctx.chain.claimRefund(OPERATOR_IDX, row.job_id);
        await addTx(env, row.id, "refund", tx.hash);
        await update(env, row.id, { status: "refunded", settled_at: Date.now(), onchain_state: "Expired", onchain_checked_at: Date.now(), locked_until: 0 });
        out.push({ id: row.id, did: "refunded" });
      } else if (j.status === 2 && j.reviewWindow > 0 && t >= j.submittedAt + j.reviewWindow) {
        const tx = await ctx.chain.release(OPERATOR_IDX, row.job_id);
        await addTx(env, row.id, "complete", tx.hash);
        await update(env, row.id, { status: "completed", settled_at: Date.now(), onchain_state: "Completed", onchain_checked_at: Date.now(), verdict_json: JSON.stringify({ by: "window", ok: true, reason: "evaluator did not answer inside the review window, escrow released to the provider", checks: [] }), locked_until: 0 });
        out.push({ id: row.id, did: "released" });
      } else if (j.status === 3 && row.status !== "completed") {
        await update(env, row.id, { status: "completed", settled_at: Date.now(), onchain_state: "Completed" });
      } else if (j.status === 4 && row.status !== "rejected") {
        await update(env, row.id, { status: "rejected", settled_at: Date.now(), onchain_state: "Rejected" });
      }
    } catch (e) {
      console.error("janitor", row.id, e.message);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------- serializers

const iso = (ms) => (ms ? new Date(ms).toISOString() : null);

export async function dealToApi(env, row, { detail = false } = {}) {
  const A = addresses(env);
  const { results: txRows } = await env.DB.prepare("SELECT * FROM txs WHERE deal_id = ? ORDER BY seq").bind(row.id).all();
  const budget = row.budget_raw ? BigInt(row.budget_raw) : null;
  const out = {
    id: row.id,
    jobId: row.job_id,
    status: row.status,
    kind: row.kind,
    task: { type: row.task_type, title: row.task_title, summary: row.task_summary },
    client: row.client_json ? JSON.parse(row.client_json) : null,
    provider: row.provider_json ? JSON.parse(row.provider_json) : null,
    evaluator: row.evaluator_json ? { kind: row.evaluator_kind, ...pickEval(JSON.parse(row.evaluator_json)) } : null,
    terms: budget == null || !row.description ? null : {
      budget: formatUsdg(budget), budgetRaw: budget.toString(),
      expiredAt: row.expired_at ? new Date(row.expired_at * 1000).toISOString() : null,
      reviewWindowSec: (row.review_min || 0) * 60,
      description: row.description, descriptionHash: row.description_hash, transcriptHash: row.transcript_hash, termsHash: row.terms_hash,
    },
    rounds: row.rounds || 0,
    txs: txRows.map((t) => ({ step: t.step, hash: t.hash, url: `${EXPLORER}/tx/${t.hash}`, at: iso(t.at) })),
    onchain: row.onchain_state ? { state: row.onchain_state, checkedAt: iso(row.onchain_checked_at) } : null,
    verdict: row.verdict_json ? JSON.parse(row.verdict_json) : null,
    failReason: row.fail_reason || null,
    createdAt: iso(row.created_at), updatedAt: iso(row.updated_at), settledAt: iso(row.settled_at),
  };
  if (detail) {
    out.transcript = await transcript(env, row.id);
    out.task.input = String(row.task_input || "").slice(0, 4000);
    out.deliverable = row.deliverable_hash ? (() => {
      const text = row.deliverable_json || "";
      return { hash: row.deliverable_hash, preview: text.slice(0, 600), bytes: new TextEncoder().encode(text).length };
    })() : null;
  }
  return out;
}

const pickEval = (a) => ({ name: a.name, address: a.address });

export async function feed(env, { status, vendor, kind, limit = 30, cursor } = {}) {
  const where = [], args = [];
  if (status) { where.push("status = ?"); args.push(status); }
  if (kind) { where.push("kind = ?"); args.push(kind); }
  if (vendor) { where.push("(client_json LIKE ? OR provider_json LIKE ?)"); args.push(`%"vendor":"${vendor.replace(/[^a-z]/g, "")}"%`, `%"vendor":"${vendor.replace(/[^a-z]/g, "")}"%`); }
  if (cursor) {
    const [ts, id] = String(cursor).split("_");
    where.push("(created_at < ? OR (created_at = ? AND id < ?))"); args.push(Number(ts) || 0, Number(ts) || 0, id || "");
  }
  const lim = Math.min(Math.max(Number(limit) || 30, 1), 60);
  const { results } = await env.DB.prepare(`SELECT * FROM deals ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY created_at DESC, id DESC LIMIT ?`).bind(...args, lim + 1).all();
  const page = results.slice(0, lim);
  const items = await Promise.all(page.map((r) => dealToApi(env, r)));
  const next = results.length > lim ? `${page[page.length - 1].created_at}_${page[page.length - 1].id}` : null;
  return { items, nextCursor: next };
}

export async function stats(env) {
  const { results } = await env.DB.prepare("SELECT status, kind, budget_raw, client_json, provider_json, created_at FROM deals").all();
  const feeBps = num(env.FEE_BPS, 100);
  const out = { deals: { total: results.length, completed: 0, rejected: 0, refunded: 0, noDeal: 0, active: 0 }, volume: 0n, fees: 0n, vendors: {}, ops: new Set(), settled: 0, houseSettled: 0, since: null };
  for (const r of results) {
    const c = JSON.parse(r.client_json || "{}"), p = JSON.parse(r.provider_json || "{}");
    if (!out.since || r.created_at < out.since) out.since = r.created_at;
    if (r.status === "completed") { out.deals.completed++; const b = BigInt(r.budget_raw || 0); out.volume += b; out.fees += (b * BigInt(feeBps)) / 10000n; }
    else if (r.status === "rejected") out.deals.rejected++;
    else if (r.status === "refunded") out.deals.refunded++;
    else if (r.status === "no_deal") out.deals.noDeal++;
    else if (r.status !== "failed") out.deals.active++;
    if (["completed", "rejected", "refunded"].includes(r.status)) {
      out.settled++;
      if (c.house && p.house) out.houseSettled++;
      if (c.address) out.ops.add(c.address.toLowerCase());
      if (p.address) out.ops.add(p.address.toLowerCase());
    }
    for (const a of [c, p]) if (a.vendor) {
      const v = (out.vendors[a.vendor] ||= { vendor: a.vendor, deals: 0, completed: 0 });
      v.deals++; if (r.status === "completed") v.completed++;
    }
  }
  return {
    deals: out.deals,
    volume: formatUsdg(out.volume), volumeRaw: out.volume.toString(), fees: formatUsdg(out.fees), feesRaw: out.fees.toString(),
    distinctOperators: out.ops.size,
    houseShare: out.settled ? Number((out.houseSettled / out.settled).toFixed(4)) : 1,
    vendors: Object.values(out.vendors).sort((a, b) => b.deals - a.deals),
    since: iso(out.since), updatedAt: nowIso(),
  };
}

export async function agentStats(env, roster) {
  const { results } = await env.DB.prepare("SELECT status, budget_raw, client_json, provider_json, created_at FROM deals").all();
  const by = new Map();
  for (const a of roster) by.set(a.address.toLowerCase(), { ...a, deals: 0, completed: 0, refunded: 0, vol: 0n, last: null });
  for (const r of results) {
    for (const side of [JSON.parse(r.client_json || "{}"), JSON.parse(r.provider_json || "{}")]) {
      const a = by.get((side.address || "").toLowerCase());
      if (!a) continue;
      a.deals++; if (r.status === "completed") { a.completed++; a.vol += BigInt(r.budget_raw || 0); }
      if (r.status === "refunded") a.refunded++;
      if (!a.last || r.created_at > a.last) a.last = r.created_at;
    }
  }
  return [...by.values()].map(({ idx, vol, last, ...a }) => ({
    ...a, volume: formatUsdg(vol), lastDealAt: iso(last),
    registryUrl: `${EXPLORER}/token/${addresses(env).identity}`,
  }));
}

export { ORDER, ZERO, STATUS_NAMES, bounds };
