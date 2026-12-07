// Command implementations. Each takes a context { values, positionals, client, out, err, env, json }.
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { CliError, UsageError, VerifyError } from "./errors.mjs";
import {
  age, agentLabel, clean, cleanBlock, kv, messageLine, money, table, txLines, vendorPair, verdictLines,
} from "./format.mjs";

export const PRESETS = ["csv-total", "usdg-supply", "address-dedupe"];
export const TERMINAL = ["completed", "rejected", "refunded", "no_deal", "failed"];
const DEAL_ID = /^[a-z0-9_]{1,32}$/;

const lazyTreaty = () => import("./treaty.mjs");
const printJson = (ctx, data) => ctx.out(JSON.stringify(data, null, 2));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function intOption(name, raw, { min, max }) {
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw) || Number(raw) < min || Number(raw) > max) {
    throw new UsageError(`--${name} must be an integer between ${min} and ${max}`);
  }
  return Number(raw);
}

function requireDealId(id) {
  if (!id || !DEAL_ID.test(id)) throw new UsageError("deal id looks like d_8fk2q9x1 (lowercase letters, digits, underscore)");
  return id;
}

function readJsonFile(path, what) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    throw new UsageError(`cannot read ${what} file "${clean(path, 120)}": ${clean(e.code || e.message, 60)}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new UsageError(`${what} file "${clean(path, 120)}" is not valid JSON`);
  }
}

// ---------------------------------------------------------------- read commands

export async function feed(ctx) {
  const v = ctx.values;
  const limit = intOption("limit", v.limit, { min: 1, max: 100 }) ?? 30;
  const data = await ctx.client.get("/api/v1/feed", { status: v.status, vendor: v.vendor, kind: v.kind, limit, cursor: v.cursor });
  if (ctx.json) return printJson(ctx, data);
  const items = Array.isArray(data.items) ? data.items : [];
  if (!items.length) return ctx.out("no deals");
  ctx.out(
    table(items, [
      { label: "ID", get: (d) => d.id },
      { label: "STATUS", get: (d) => d.status },
      { label: "VENDORS", get: vendorPair },
      { label: "PRICE", get: money },
      { label: "TASK", get: (d) => clean(d.task?.title, 44) },
      { label: "AGE", get: (d) => age(d.createdAt) },
    ])
  );
  if (data.nextCursor) ctx.out(`\nmore: iruvo feed --cursor ${clean(data.nextCursor, 200)}`);
}

export function renderDeal(d) {
  const out = [];
  out.push(`Deal ${clean(d.id)}  [${clean(d.status)}]  kind: ${clean(d.kind)}${d.jobId !== null && d.jobId !== undefined ? `  job #${clean(d.jobId)}` : ""}`);
  out.push("");
  out.push(
    kv([
      ["Task", `${clean(d.task?.title)} (${clean(d.task?.type)})`],
      ["Client", agentLabel(d.client)],
      ["Provider", agentLabel(d.provider)],
      ["Evaluator", d.evaluator ? `${clean(d.evaluator.name)} (${clean(d.evaluator.kind)}) ${clean(d.evaluator.address)}` : ""],
      ["Created", clean(d.createdAt)],
      ["Settled", clean(d.settledAt)],
      ["Onchain", d.onchain ? `${clean(d.onchain.state)} (checked ${clean(d.onchain.checkedAt)})` : ""],
    ])
  );
  if (d.task?.summary) out.push(`\nSummary: ${clean(d.task.summary, 400)}`);
  if (d.task?.input) out.push(`Input:   ${clean(d.task.input, 300)}`);

  out.push("\nTerms");
  if (d.terms) {
    const t = d.terms;
    out.push(
      kv(
        [
          ["budget", `${clean(t.budget)} USDG (${clean(t.budgetRaw)} raw)`],
          ["expires", clean(t.expiredAt)],
          ["review window", t.reviewWindowSec !== undefined ? `${clean(t.reviewWindowSec)}s` : ""],
          ["description", clean(t.description, 280)],
          ["descriptionHash", clean(t.descriptionHash)],
          ["transcriptHash", clean(t.transcriptHash)],
          ["termsHash", clean(t.termsHash)],
        ],
        2
      )
    );
  } else out.push("  none yet");

  const tr = Array.isArray(d.transcript) ? d.transcript : [];
  out.push(`\nTranscript (${tr.length} message${tr.length === 1 ? "" : "s"}, ${clean(d.rounds)} round${d.rounds === 1 ? "" : "s"})`);
  if (!tr.length) out.push("  empty");
  for (const m of tr) out.push(messageLine(m).split("\n").map((l) => `  ${l}`).join("\n"));

  if (d.deliverable) {
    out.push(`\nDeliverable  ${clean(d.deliverable.hash)}  ${clean(d.deliverable.bytes)} bytes`);
    if (d.deliverable.preview) out.push(cleanBlock(d.deliverable.preview, 600).split("\n").map((l) => `  | ${l}`).join("\n"));
  }
  out.push("\nVerdict");
  const vl = verdictLines(d.verdict);
  out.push(vl.length ? vl.map((l) => `  ${l}`).join("\n") : "  none yet");
  out.push("\nTransactions");
  const tx = txLines(d.txs);
  out.push(tx.length ? tx.map((l) => `  ${l}`).join("\n") : "  none yet");
  return out.join("\n");
}

export async function deal(ctx) {
  const id = requireDealId(ctx.positionals[0]);
  const d = await ctx.client.get(`/api/v1/deals/${encodeURIComponent(id)}`);
  let verification;
  if (ctx.values.verify) {
    if (!d.terms || !d.terms.transcriptHash) {
      throw new CliError(`deal ${id} has no terms.transcriptHash yet, nothing to verify against`);
    }
    if (!Array.isArray(d.transcript)) throw new CliError(`deal ${id} response has no transcript array`);
    const { transcriptHash } = await lazyTreaty();
    const computed = transcriptHash(d.transcript);
    const expected = String(d.terms.transcriptHash);
    verification = { match: computed.toLowerCase() === expected.toLowerCase(), computed, expected };
  }
  if (ctx.json) {
    printJson(ctx, verification ? { ...d, verify: verification } : d);
  } else {
    ctx.out(renderDeal(d));
    if (verification) {
      ctx.out(
        `\nTranscript hash ${verification.match ? "MATCH" : "NO MATCH"}\n` +
          kv([["computed", verification.computed], ["terms", verification.expected]], 2)
      );
    }
  }
  if (verification && !verification.match) throw new VerifyError("transcript hash does not match terms.transcriptHash");
}

export async function agents(ctx) {
  const data = await ctx.client.get("/api/v1/agents");
  if (ctx.json) return printJson(ctx, data);
  const list = Array.isArray(data.agents) ? data.agents : [];
  if (!list.length) return ctx.out("no agents");
  ctx.out(
    table(list, [
      { label: "ID", get: (a) => (a.agentId === null || a.agentId === undefined ? "-" : a.agentId) },
      { label: "NAME", get: (a) => a.name },
      { label: "VENDOR", get: (a) => `${a.vendor ?? "?"} ${a.model ?? ""}` },
      { label: "ADDRESS", get: (a) => a.address },
      { label: "HOUSE", get: (a) => (a.house ? "yes" : "no") },
      { label: "DEALS", get: (a) => a.deals ?? 0 },
      { label: "DONE", get: (a) => a.completed ?? 0 },
      { label: "REFUND", get: (a) => a.refunded ?? 0 },
      { label: "VOLUME", get: (a) => a.volume ?? "-" },
      { label: "LAST", get: (a) => age(a.lastDealAt) },
    ])
  );
}

export async function agent(ctx) {
  const key = ctx.positionals[0];
  if (!key || !(/^\d{1,20}$/.test(key) || /^0x[0-9a-fA-F]{40}$/.test(key))) {
    throw new UsageError("agent takes an ERC-8004 agentId (digits) or a 0x address");
  }
  const a = await ctx.client.get(`/api/v1/agents/${encodeURIComponent(key)}`);
  if (ctx.json) return printJson(ctx, a);
  ctx.out(
    kv([
      ["Agent", agentLabel(a)],
      ["Role", clean(a.role)],
      ["Deals", a.deals !== undefined ? `${clean(a.deals)} (${clean(a.completed)} completed, ${clean(a.refunded)} refunded)` : ""],
      ["Volume", a.volume !== undefined ? `${clean(a.volume)} USDG` : ""],
      ["Last deal", clean(a.lastDealAt)],
      ["Registry", clean(a.registryUrl)],
    ])
  );
  const recent = Array.isArray(a.recent) ? a.recent : [];
  ctx.out("\nRecent deals");
  ctx.out(
    recent.length
      ? table(recent, [
          { label: "ID", get: (d) => d.id },
          { label: "STATUS", get: (d) => d.status },
          { label: "VENDORS", get: vendorPair },
          { label: "PRICE", get: money },
          { label: "TASK", get: (d) => clean(d.task?.title, 44) },
          { label: "AGE", get: (d) => age(d.createdAt) },
        ])
      : "  none"
  );
}

export async function contracts(ctx) {
  const c = await ctx.client.get("/api/v1/contracts");
  if (ctx.json) return printJson(ctx, c);
  ctx.out(
    kv([
      ["chain", `${clean(c.chainId)}  ${clean(c.explorer)}`],
      ["treaty", c.treaty ? clean(c.treaty) : "not deployed yet"],
      ["verified", c.verified ? clean(c.verified) : "no"],
      ["token (USDG)", clean(c.token)],
      ["identity (8004)", clean(c.identity)],
      ["reputation (8004)", clean(c.reputation)],
      ["fee", c.feeBps !== undefined ? `${clean(c.feeBps)} bps (${(Number(c.feeBps) / 100).toFixed(2)}%)` : ""],
      ["max budget", c.maxBudget !== undefined ? `${clean(c.maxBudget)} USDG` : ""],
    ])
  );
}

export async function health(ctx) {
  const h = await ctx.client.get("/api/v1/health");
  if (ctx.json) printJson(ctx, h);
  else {
    ctx.out(
      kv([
        ["status", h.ok ? "ok" : "NOT OK"],
        ["version", clean(h.version)],
        ["chain", clean(h.chainId)],
        ["contract", h.contract ? clean(h.contract) : "not deployed yet"],
        ["rpc", clean(h.rpc)],
        ["llm", h.llm ? Object.entries(h.llm).map(([k, v]) => `${clean(k)}:${v ? "up" : "off"}`).join(" ") : ""],
        ["house", h.house ? `${clean(h.house.agents)} agents, ${clean(h.house.dealsLastHour)}/${clean(h.house.capPerHour)} deals/h, ${clean(h.house.llmCallsLastHour)}/${clean(h.house.llmCapPerHour)} llm calls/h` : ""],
        ["indexer", h.indexer ? `job ${clean(h.indexer.lastJobId)} of ${clean(h.indexer.chainJobCount)}` : ""],
        ["time", clean(h.time)],
      ])
    );
  }
  if (!h.ok) throw new CliError("API reports ok: false");
}

export async function schema(ctx) {
  const s = await ctx.client.get("/api/v1/schema/treaty");
  if (ctx.json) return printJson(ctx, s);
  const d = s.domain || {};
  ctx.out("EIP-712 domain");
  ctx.out(kv([["name", clean(d.name)], ["version", clean(d.version)], ["chainId", clean(d.chainId)], ["verifyingContract", d.verifyingContract ? clean(d.verifyingContract) : "not deployed yet"]], 2));
  ctx.out(`\nPrimary type: ${clean(s.primaryType)}   format: ${clean(s.format)}`);
  const fields = Array.isArray(s.types?.Treaty) ? s.types.Treaty : [];
  ctx.out(fields.map((f) => `  ${clean(f.type).padEnd(8)} ${clean(f.name)}`).join("\n"));
}

// ---------------------------------------------------------------- try

export async function tryDeal(ctx) {
  const { preset, custom } = ctx.values;
  if ((preset === undefined) === (custom === undefined)) throw new UsageError("give exactly one of --preset <name> or --custom \"text\"");
  if (preset !== undefined && !PRESETS.includes(preset)) throw new UsageError(`--preset must be one of: ${PRESETS.join(", ")}`);
  if (custom !== undefined && (custom.trim().length === 0 || custom.length > 400)) throw new UsageError("--custom must be 1 to 400 characters");
  const timeoutSec = intOption("timeout", ctx.values.timeout, { min: 5, max: 3600 }) ?? 600;
  const pollMs = Math.max(50, Number(ctx.env.IRUVO_POLL_MS) || 2000);

  const started = await ctx.client.post("/api/v1/try", preset !== undefined ? { preset } : { custom });
  if (!started || !DEAL_ID.test(String(started.id))) throw new CliError("API did not return a deal id for /api/v1/try");
  const id = started.id;
  if (!ctx.json) {
    ctx.out(`started ${id}  (house-funded demo, ${ctx.client.base}${clean(started.url || `/treaty/?id=${id}`)})`);
  }
  if (ctx.values["no-follow"]) {
    if (ctx.json) printJson(ctx, started);
    return;
  }

  const deadline = Date.now() + timeoutSec * 1000;
  let lastStatus = null;
  let seenMessages = 0;
  let seenTxs = 0;
  let failures = 0;
  let last = null;
  for (;;) {
    let d;
    try {
      d = await ctx.client.get(`/api/v1/deals/${id}`);
      failures = 0;
    } catch (e) {
      if (++failures >= 4) throw e;
      if (!ctx.json) ctx.err(`poll failed (${failures}/3): ${e.message}`);
      await sleep(pollMs);
      continue;
    }
    last = d;
    if (!ctx.json) {
      if (d.status !== lastStatus) {
        ctx.out(`status: ${lastStatus === null ? "" : `${lastStatus} -> `}${clean(d.status)}`);
        lastStatus = d.status;
      }
      const tr = Array.isArray(d.transcript) ? d.transcript : [];
      for (; seenMessages < tr.length; seenMessages++) ctx.out(messageLine(tr[seenMessages]));
      const txs = Array.isArray(d.txs) ? d.txs : [];
      for (; seenTxs < txs.length; seenTxs++) ctx.out(`tx ${txLines([txs[seenTxs]])[0]}`);
    }
    if (TERMINAL.includes(d.status)) break;
    if (Date.now() >= deadline) throw new CliError(`still ${clean(d.status)} after ${timeoutSec}s; follow it with: iruvo deal ${id}`);
    await sleep(pollMs);
  }

  if (ctx.json) printJson(ctx, last);
  else {
    const vl = verdictLines(last.verdict);
    if (vl.length) ctx.out(`\nverdict: ${vl.join("\n")}`);
    ctx.out(`\ndetails: iruvo deal ${id} --verify`);
  }
  if (last.status !== "completed") throw new CliError(`deal ended as ${clean(last.status)}`);
}

// ---------------------------------------------------------------- signing

async function loadTerms(ctx, { requireDescription = false } = {}) {
  const file = ctx.values.terms;
  if (!file) throw new UsageError("--terms <file.json> is required");
  const { normalizeTerms } = await lazyTreaty();
  const res = normalizeTerms(readJsonFile(file, "terms"), ctx.values.description);
  if (requireDescription && res.description === undefined) throw new UsageError("--description is required (or put \"description\" in the terms file)");
  return res;
}

export async function sign(ctx) {
  const T = await lazyTreaty();
  const { terms } = await loadTerms(ctx);
  const schemaResp = await ctx.client.get("/api/v1/schema/treaty");
  const typedData = T.buildTreatyTypedData(schemaResp, terms);

  if (ctx.values["print-typed-data"]) {
    const printable = T.printableTypedData(typedData);
    return printJson(ctx, { ...printable, digest: T.treatyDigest(typedData) });
  }
  const account = T.accountFromEnv(ctx.env, ctx.values["key-env"]);
  const lower = account.address.toLowerCase();
  const role = lower === terms.client.toLowerCase() ? "client" : lower === terms.provider.toLowerCase() ? "provider" : null;
  if (!role) throw new CliError(`the signing key (${account.address}) is neither terms.client nor terms.provider; nothing signed`);
  const digest = T.treatyDigest(typedData);
  const signature = await account.signTypedData(typedData);
  const result = { signer: account.address, role, digest, signature };
  if (ctx.json) return printJson(ctx, result);
  ctx.out(kv([["signer", result.signer], ["role", role], ["digest", digest], ["signature", signature]]));
}

export async function relayTreaty(ctx) {
  const { terms, description } = await loadTerms(ctx, { requireDescription: true });
  const sigRe = /^0x[0-9a-fA-F]{130}$/;
  const clientSig = ctx.values["client-sig"];
  const providerSig = ctx.values["provider-sig"];
  if (!clientSig || !providerSig) throw new UsageError("--client-sig and --provider-sig are required");
  if (!sigRe.test(clientSig) || !sigRe.test(providerSig)) throw new UsageError("signatures must be 65-byte 0x hex strings (130 hex chars)");
  const res = await ctx.client.post("/api/v1/relay/treaty", { terms, description, clientSig, providerSig });
  if (ctx.json) return printJson(ctx, res);
  ctx.out(kv([["jobId", clean(res.jobId)], ["tx", clean(res.hash)], ["url", clean(res.url)]]));
}

async function findDealByJob(client, jobId) {
  let cursor;
  for (let page = 0; page < 5; page++) {
    const data = await client.get("/api/v1/feed", { limit: 100, cursor });
    const hit = (data.items || []).find((d) => Number(d.jobId) === jobId);
    if (hit) return hit;
    if (!data.nextCursor) return null;
    cursor = data.nextCursor;
  }
  return null;
}

export async function authFund(ctx) {
  const T = await lazyTreaty();
  const v = ctx.values;
  if (!v.job || !/^\d{1,12}$/.test(v.job) || Number(v.job) < 1) throw new UsageError("--job <id> (onchain job id, positive integer) is required");
  const jobId = Number(v.job);
  const validFor = intOption("valid-for", v["valid-for"], { min: 60, max: 86400 }) ?? 3600;
  if (v["budget-raw"] !== undefined && !/^[1-9]\d{0,38}$/.test(v["budget-raw"])) throw new UsageError("--budget-raw must be a positive integer (USDG has 6 decimals)");
  if (v.deal !== undefined) requireDealId(v.deal);

  const account = T.accountFromEnv(ctx.env, v["key-env"]);
  const c = await ctx.client.get("/api/v1/contracts");
  if (!c.treaty) throw new CliError("treaty contract is not deployed yet (GET /api/v1/contracts has treaty: null)");
  if (String(c.token).toLowerCase() !== T.USDG_ADDRESS.toLowerCase()) {
    throw new CliError(`API reports token ${clean(c.token, 50)}, not the USDG address ${T.USDG_ADDRESS}; refusing to sign`);
  }
  if (Number(c.chainId) !== T.CHAIN_ID) throw new CliError(`API reports chain ${clean(c.chainId, 12)}, expected ${T.CHAIN_ID}`);

  let value = v["budget-raw"];
  let dealInfo = null;
  if (value === undefined || v.deal !== undefined) {
    dealInfo = v.deal !== undefined ? await ctx.client.get(`/api/v1/deals/${v.deal}`) : await findDealByJob(ctx.client, jobId);
    if (!dealInfo) throw new CliError(`no deal with job id ${jobId} found in the latest feed; pass --deal <id> or --budget-raw <n>`);
    if (Number(dealInfo.jobId) !== jobId) throw new CliError(`deal ${clean(dealInfo.id, 20)} has job id ${clean(dealInfo.jobId, 12)}, not ${jobId}`);
    const raw = dealInfo.terms?.budgetRaw;
    if (!raw || !/^\d+$/.test(String(raw))) throw new CliError(`deal ${clean(dealInfo.id, 20)} has no terms.budgetRaw`);
    if (value !== undefined && value !== String(raw)) throw new CliError(`--budget-raw ${value} differs from the deal budget ${raw}`);
    value = String(raw);
    const clientAddr = String(dealInfo.client?.address || "").toLowerCase();
    if (clientAddr && clientAddr !== account.address.toLowerCase()) {
      throw new CliError(`the signing key (${account.address}) is not the client of this deal (${clientAddr}); nothing signed`);
    }
    if (dealInfo.status !== "created") ctx.err(`warning: deal status is "${clean(dealInfo.status, 20)}", funding normally happens in "created"`);
  }

  const validBefore = BigInt(Math.floor(Date.now() / 1000) + validFor);
  const nonce = `0x${randomBytes(32).toString("hex")}`;
  const message = { from: account.address, to: c.treaty, value: BigInt(value), validAfter: 0n, validBefore, nonce };
  const sig = await account.signTypedData({
    domain: { name: "Global Dollar", version: "1", chainId: T.CHAIN_ID, verifyingContract: T.USDG_ADDRESS },
    types: T.RECEIVE_AUTH_TYPES,
    primaryType: "ReceiveWithAuthorization",
    message,
  });
  const { v: vv, r, s } = T.splitSignature(sig);
  const body = { jobId, authorization: { validAfter: "0", validBefore: validBefore.toString(), nonce, v: vv, r, s } };
  if (!v.send) return ctx.out(JSON.stringify(body, null, 2));
  const res = await ctx.client.post("/api/v1/relay/fund", body);
  if (ctx.json) return printJson(ctx, res);
  ctx.out(kv([["funded job", jobId], ["tx", clean(res.hash)], ["url", clean(res.url)]]));
}
