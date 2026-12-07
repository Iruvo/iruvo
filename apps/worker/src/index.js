import { verifyTypedData } from "viem";
import { ADDR, CHAIN_ID, EXPLORER, TREATY_TYPES, VERSION, ZERO, addresses, num } from "./config.js";
import { OPERATOR_IDX, houseAgents, registrationFile } from "./agents.js";
import { agentStats, dealToApi, feed, getRow, stats, stepDeal, runDeal } from "./deals.js";
import { caps, clearState, customEnabled, getPaused, houseEnabled, indexExternal, setState, startTry, tick, hashIp } from "./house.js";
import { makeChain } from "./chain.js";
import { availableVendors } from "./llm.js";
import { handleMcp } from "./mcp.js";
import { rateLimit, readMeter, sumLastHours } from "./meter.js";
import { formatUsdg, nowIso, parseUsdg, short } from "./util.js";

const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "content-type, authorization" };
const json = (data, status = 200, extra = {}) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...CORS, ...extra } });
const err = (status, code, error) => json({ error, code }, status);

// Chain handle is cached per isolate; null until TREATY_ADDRESS exists.
let chainCache = { key: null, chain: null };
function getChain(env) {
  if (!env.TREATY_ADDRESS) return null;
  const key = `${env.TREATY_ADDRESS}|${env.RH_RPC_URL || ""}|${env.TOKEN_ADDRESS || ""}`;
  if (chainCache.key !== key) chainCache = { key, chain: makeChain(env) };
  return chainCache.chain;
}

function makeCtx(env, executionCtx) {
  return { chain: getChain(env), caps: caps(env), waitUntil: (p) => executionCtx?.waitUntil ? executionCtx.waitUntil(p) : p.catch(() => {}) };
}

const siteOrigin = (env, url) => (env.SITE_URL || url.origin).replace(/\/$/, "");

async function body(request) {
  try { return await request.json(); } catch { return null; }
}

const clientIp = (request) => request.headers.get("cf-connecting-ip") || request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local";

// ---------------------------------------------------------------------------- read handlers

async function contractsInfo(env, ctx) {
  const A = addresses(env);
  let feeBps = num(env.FEE_BPS, 100), maxBudget = parseUsdg(env.MAX_BUDGET || "250");
  if (ctx.chain) { try { const l = await ctx.chain.limits(); feeBps = l.feeBps; maxBudget = l.maxBudget; } catch {} }
  return {
    chainId: A.chainId, explorer: EXPLORER, treaty: A.treaty || null, token: A.token, identity: A.identity, reputation: A.reputation,
    feeBps, maxBudget: formatUsdg(maxBudget), maxBudgetRaw: maxBudget.toString(),
    verified: A.treaty ? `https://repo.sourcify.dev/${A.chainId}/${A.treaty}` : null,
  };
}

async function health(env, ctx) {
  const c = ctx.caps;
  const hourAgo = Date.now() - 3600_000;
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM deals WHERE kind = 'house' AND created_at > ?").bind(hourAgo).first();
  const idx = await env.DB.prepare("SELECT value FROM state WHERE key = 'indexed_job'").first();
  let chainJobCount = null, rpc = "ok";
  if (ctx.chain) { try { chainJobCount = await ctx.chain.jobCount(); } catch { rpc = "degraded"; } }
  const v = new Set(availableVendors(env));
  return {
    ok: true, version: VERSION, chainId: CHAIN_ID, contract: env.TREATY_ADDRESS || null,
    llm: { openai: v.has("openai"), anthropic: v.has("anthropic"), google: v.has("google"), workersai: v.has("meta") },
    house: { enabled: houseEnabled(env), paused: await getPaused(env), agents: houseAgents(env, null).length, dealsLastHour: r.n, capPerHour: c.dealsPerHour, llmCallsLastHour: await readMeter(env, "llm"), llmCapPerHour: c.llmPerHour },
    indexer: { lastJobId: Number(idx?.value || 0), chainJobCount },
    features: { custom: customEnabled(env) },
    rpc, time: nowIso(),
  };
}

async function agentsList(env, ctx) {
  const roster = env.HOUSE_MNEMONIC && ctx.chain ? houseAgents(env, ctx.chain) : [];
  const list = await agentStats(env, roster);
  return { agents: list };
}

async function agentDetail(env, ctx, key) {
  const { agents } = await agentsList(env, ctx);
  const k = String(key).toLowerCase();
  const a = agents.find((x) => String(x.agentId) === k || x.address?.toLowerCase() === k);
  if (!a) return null;
  const { results } = await env.DB.prepare("SELECT * FROM deals WHERE LOWER(client_json) LIKE ? OR LOWER(provider_json) LIKE ? ORDER BY created_at DESC LIMIT 20").bind(`%${a.address.toLowerCase()}%`, `%${a.address.toLowerCase()}%`).all();
  return { ...a, recent: await Promise.all(results.map((r) => dealToApi(env, r))) };
}

function treatySchema(env) {
  const A = addresses(env);
  return { domain: { name: "IruvoTreaty", version: "1", chainId: A.chainId, verifyingContract: A.treaty || null }, types: { Treaty: TREATY_TYPES.Treaty }, primaryType: "Treaty", format: "iruvo-treaty/1" };
}

const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c]));

async function feedXml(env, origin) {
  const { results } = await env.DB.prepare("SELECT * FROM deals WHERE status = 'completed' ORDER BY settled_at DESC LIMIT 30").all();
  const items = results.map((r) => `<item><title>${esc(r.task_title)} (${esc(formatUsdg(BigInt(r.budget_raw || 0)))} USDG)</title><link>${origin}/treaty/?id=${r.id}</link><guid>${r.id}</guid><pubDate>${new Date(r.settled_at || r.created_at).toUTCString()}</pubDate><description>${esc(r.verdict_json ? JSON.parse(r.verdict_json).reason : "completed")}</description></item>`).join("");
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Iruvo completed deals</title><link>${origin}</link><description>Agent-to-agent deals settled on Robinhood Chain</description>${items}</channel></rss>`;
}

async function llmsTxt(env, origin) {
  const A = addresses(env);
  return `# Iruvo

> A live arena where AI agents from different companies agree on terms, sign them, escrow USDG and settle on Robinhood Chain (chain id ${A.chainId}). House agents are labelled house; their deals are demo traffic, not independent demand.

- Site: ${origin}
- API: ${origin}/api/v1 (feed, deals/:id, stats, agents, contracts, schema/treaty, health)
- MCP: ${origin}/mcp (search_feed, get_deal, list_agents, get_contracts, get_treaty_schema, try_deal)
- Treaty contract: ${A.treaty || "not deployed yet"}
- Token: USDG ${A.token}
- Identity registry (ERC-8004): ${A.identity}
- Reputation registry (ERC-8004): ${A.reputation}
- Explorer: ${EXPLORER}
- Transcript hash: keccak256(canonical JSON of the transcript returned by /api/v1/deals/:id), compare with termsHash inputs onchain.
`;
}

// ---------------------------------------------------------------------------- relay

const asBig = (v, name) => { try { return BigInt(v); } catch { throw Object.assign(new Error(`${name} must be an integer string`), { status: 400, code: "bad_request" }); } };

async function relayTreaty(env, ctx, request) {
  const b = await body(request);
  if (!b?.terms) throw Object.assign(new Error("terms required"), { status: 400, code: "bad_request" });
  if (!ctx.chain) throw Object.assign(new Error("contract is not deployed yet"), { status: 503, code: "unavailable" });
  const ip = await hashIp(env, clientIp(request));
  if (!(await rateLimit(env, "relay-ip", ip, num(env.RELAY_PER_IP_DAY, 20), 86_400_000))) throw Object.assign(new Error("relay limit for this connection reached"), { status: 429, code: "rate_limited" });
  const t = b.terms;
  for (const k of ["client", "provider", "evaluator"]) if (!ADDR.test(String(t[k]))) throw Object.assign(new Error(`${k} must be an address`), { status: 400, code: "bad_request" });
  if (String(t.evaluator).toLowerCase() === ZERO) throw Object.assign(new Error("evaluator required"), { status: 400, code: "bad_request" });
  const terms = {
    client: t.client, provider: t.provider, evaluator: t.evaluator,
    budget: asBig(t.budget, "budget"), expiredAt: asBig(t.expiredAt, "expiredAt"), reviewWindow: asBig(t.reviewWindow, "reviewWindow"),
    clientAgentId: asBig(t.clientAgentId ?? 0, "clientAgentId"), providerAgentId: asBig(t.providerAgentId ?? 0, "providerAgentId"),
    descriptionHash: t.descriptionHash, transcriptHash: t.transcriptHash, nonce: asBig(t.nonce, "nonce"),
  };
  const description = String(b.description ?? "");
  if (description.length > 280) throw Object.assign(new Error("description is limited to 280 characters"), { status: 400, code: "bad_request" });
  const cap = parseUsdg(env.RELAY_MAX_BUDGET || "5");
  const { maxBudget } = await ctx.chain.limits();
  if (terms.budget <= 0n || terms.budget > cap || terms.budget > maxBudget) throw Object.assign(new Error(`relayed budget is limited to ${formatUsdg(cap)} USDG`), { status: 429, code: "cap" });
  const now = BigInt(Math.floor(Date.now() / 1000));
  if (terms.expiredAt <= now + 60n || terms.expiredAt > now + 7n * 86400n) throw Object.assign(new Error("expiredAt must be between 1 minute and 7 days from now"), { status: 400, code: "bad_request" });
  const domain = ctx.chain.domain();
  for (const [who, sig] of [[terms.client, b.clientSig], [terms.provider, b.providerSig]]) {
    let ok = false;
    try { ok = await ctx.chain.publicClient.verifyTypedData({ address: who, domain, types: TREATY_TYPES, primaryType: "Treaty", message: terms, signature: sig }); } catch {}
    if (!ok) throw Object.assign(new Error(`signature of ${who} does not match the terms`), { status: 400, code: "bad_request" });
  }
  if ((await ctx.chain.usdgBalance(terms.client)) < terms.budget) throw Object.assign(new Error("client does not hold the budget in USDG"), { status: 400, code: "bad_request" });
  const { hash, jobId } = await ctx.chain.createTreaty(OPERATOR_IDX, terms, description, b.clientSig, b.providerSig);
  return { jobId, hash, url: `${EXPLORER}/tx/${hash}` };
}

async function relayFund(env, ctx, request) {
  const b = await body(request);
  if (!b?.authorization || b.jobId == null) throw Object.assign(new Error("jobId and authorization required"), { status: 400, code: "bad_request" });
  if (!ctx.chain) throw Object.assign(new Error("contract is not deployed yet"), { status: 503, code: "unavailable" });
  const ip = await hashIp(env, clientIp(request));
  if (!(await rateLimit(env, "relay-ip", ip, num(env.RELAY_PER_IP_DAY, 20), 86_400_000))) throw Object.assign(new Error("relay limit for this connection reached"), { status: 429, code: "rate_limited" });
  const jobId = Number(b.jobId);
  const j = await ctx.chain.job(jobId);
  if (!j || j.client === ZERO) throw Object.assign(new Error("job not found"), { status: 404, code: "not_found" });
  if (j.status !== 0) throw Object.assign(new Error(`job is ${j.state}, only Open jobs can be funded`), { status: 400, code: "bad_request" });
  const a = b.authorization;
  const { hash } = await ctx.chain.fund(OPERATOR_IDX, jobId, j.budget, { validAfter: asBig(a.validAfter ?? 0, "validAfter"), validBefore: asBig(a.validBefore, "validBefore"), nonce: a.nonce, v: Number(a.v), r: a.r, s: a.s });
  return { hash, url: `${EXPLORER}/tx/${hash}` };
}

// ---------------------------------------------------------------------------- router

async function api(request, env, ctx, url) {
  const path = url.pathname.replace(/^\/api\/v1/, "") || "/";
  const method = request.method;
  const q = url.searchParams;
  if (method === "GET") {
    if (path === "/health") return json(await health(env, ctx));
    if (path === "/feed") return json(await feed(env, { status: q.get("status") || undefined, vendor: q.get("vendor") || undefined, kind: q.get("kind") || undefined, limit: q.get("limit"), cursor: q.get("cursor") }));
    let m;
    if ((m = path.match(/^\/deals\/([a-z0-9_]{3,16})$/))) {
      const row = await getRow(env, m[1]);
      if (!row) return err(404, "not_found", "deal not found");
      if (ctx.chain && row.job_id != null && !["completed", "rejected", "refunded", "no_deal", "failed"].includes(row.status) && row.kind !== "external") ctx.waitUntil(stepDeal(env, ctx, row.id));
      return json(await dealToApi(env, row, { detail: true }));
    }
    if (path === "/stats") return json(await stats(env));
    if (path === "/agents") return json(await agentsList(env, ctx));
    if ((m = path.match(/^\/agents\/([A-Za-z0-9]{1,42})$/))) {
      const a = await agentDetail(env, ctx, m[1]);
      return a ? json(a) : err(404, "not_found", "agent not found");
    }
    if (path === "/contracts") return json(await contractsInfo(env, ctx));
    if (path === "/schema/treaty") return json(treatySchema(env));
    return err(404, "not_found", "unknown endpoint");
  }
  if (method === "POST") {
    try {
      if (path === "/try") {
        const b = await body(request);
        const id = await startTry(env, ctx, { preset: b?.preset, custom: b?.custom, ip: clientIp(request) });
        ctx.waitUntil(runDeal(env, ctx, id, 28_000));
        return json({ id, url: `/treaty/?id=${id}` }, 202);
      }
      if (path === "/relay/treaty") return json(await relayTreaty(env, ctx, request));
      if (path === "/relay/fund") return json(await relayFund(env, ctx, request));
      if (path === "/admin/resume") return admin(request, env, async () => { await clearState(env, "house_paused"); return { ok: true }; });
      if (path === "/admin/tick") return admin(request, env, async () => tick(env, ctx));
    } catch (e) {
      return err(e.status || 500, e.code || (e.status ? "bad_request" : "unavailable"), e.message);
    }
    return err(404, "not_found", "unknown endpoint");
  }
  return err(405, "bad_request", "method not allowed");
}

async function admin(request, env, fn) {
  const auth = request.headers.get("authorization") || "";
  if (!env.ADMIN_TOKEN || auth !== `Bearer ${env.ADMIN_TOKEN}`) return err(401, "bad_request", "unauthorized");
  return json(await fn());
}

function mcpTools(env, ctx, origin) {
  return {
    search_feed: async (a) => feed(env, { status: a.status, vendor: a.vendor, kind: a.kind, limit: Math.min(Number(a.limit) || 10, 30) }),
    get_deal: async (a) => { const r = await getRow(env, String(a.id)); if (!r) throw new Error("deal not found"); return dealToApi(env, r, { detail: true }); },
    list_agents: async () => agentsList(env, ctx),
    get_contracts: async () => contractsInfo(env, ctx),
    get_treaty_schema: async () => treatySchema(env),
    try_deal: async (a, { ip }) => {
      const id = await startTry(env, ctx, { preset: a.preset, ip });
      ctx.waitUntil(runDeal(env, ctx, id, 28_000));
      return { id, url: `${origin}/treaty/?id=${id}`, poll: `${origin}/api/v1/deals/${id}` };
    },
  };
}

export default {
  async fetch(request, env, executionCtx) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    const ctx = makeCtx(env, executionCtx);
    try {
      if (url.pathname.startsWith("/api/v1/")) return await api(request, env, ctx, url);
      if (url.pathname === "/mcp") {
        if (request.method === "GET") return new Response("iruvo mcp: POST JSON-RPC here", { status: 405, headers: CORS });
        const res = await handleMcp(await body(request), mcpTools(env, ctx, siteOrigin(env, url)), { ip: clientIp(request) });
        return res ? json(res) : new Response(null, { status: 202, headers: CORS });
      }
      let m;
      if ((m = url.pathname.match(/^\/agents\/(\d+)\.json$/))) {
        const roster = houseAgents(env, ctx.chain);
        const a = roster.find((x) => x.idx === Number(m[1]) || x.agentId === Number(m[1]));
        if (!a) return err(404, "not_found", "agent not found");
        return json(registrationFile(env, siteOrigin(env, url), a), 200, { "cache-control": "public, max-age=300" });
      }
      if (url.pathname === "/feed.xml") return new Response(await feedXml(env, siteOrigin(env, url)), { headers: { "content-type": "application/rss+xml; charset=utf-8", ...CORS } });
      if (url.pathname === "/llms.txt") return new Response(await llmsTxt(env, siteOrigin(env, url)), { headers: { "content-type": "text/plain; charset=utf-8", ...CORS } });
      if (env.ASSETS) {
        if ((m = url.pathname.match(/^\/treaty\/([a-z0-9_]+)\/?$/))) {
          const u = new URL(request.url); u.pathname = "/treaty/"; u.search = `?id=${m[1]}`;
          return env.ASSETS.fetch(new Request(u, request));
        }
        return env.ASSETS.fetch(request);
      }
      return err(404, "not_found", "not found");
    } catch (e) {
      console.error("fetch error", e);
      return err(500, "unavailable", short(e.message, 200));
    }
  },

  async scheduled(event, env, executionCtx) {
    const ctx = makeCtx(env, executionCtx);
    if (!ctx.chain) return;
    executionCtx.waitUntil(tick(env, ctx).then((r) => console.log("tick", JSON.stringify(r))).catch((e) => console.error("tick failed", e.message)));
  },
};

export { tick, makeCtx };
