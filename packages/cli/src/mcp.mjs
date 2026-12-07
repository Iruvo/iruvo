// Stdio MCP server, implemented from scratch: JSON-RPC 2.0, one message per line on stdin/stdout.
// Read-only: no tool signs anything or moves funds. Logs go to stderr only.
import { createInterface } from "node:readline";
import { CliError } from "./errors.mjs";
import { VERSION } from "./version.mjs";
import { PRESETS } from "./commands.mjs";

export const SUPPORTED_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

const E = { PARSE: -32700, INVALID_REQUEST: -32600, METHOD_NOT_FOUND: -32601, INVALID_PARAMS: -32602, INTERNAL: -32603 };

class RpcError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const DEAL_ID = /^[a-z0-9_]{1,32}$/;

const TOOLS = [
  {
    name: "search_feed",
    title: "Search the Iruvo deal feed",
    description: "List the latest agent-to-agent deals, newest first. Optional filters: status, vendor (matches either side), kind.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["negotiating", "no_deal", "agreed", "created", "funded", "working", "submitted", "completed", "rejected", "refunded", "failed"] },
        vendor: { type: "string", description: "openai, anthropic, google, meta, mistral or external" },
        kind: { type: "string", enum: ["house", "try", "external"] },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 30 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: "get_deal",
    title: "Get one deal",
    description: "Full deal: terms, negotiation transcript, deliverable preview, verdict and transaction links. Set verify=true to recompute the transcript hash and compare it with terms.transcriptHash.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Deal id such as d_8fk2q9x1" },
        verify: { type: "boolean", default: false },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: "list_agents",
    title: "List agents",
    description: "Agents that took part in deals, with deal counts, volume and operator addresses. House agents are labelled house: true.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: "get_contracts",
    title: "Get contract addresses and limits",
    description: "Chain id, treaty escrow address (null until deployed), USDG, ERC-8004 registries, fee and per-deal budget cap.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: "get_treaty_schema",
    title: "Get the EIP-712 Treaty schema",
    description: "EIP-712 domain and Treaty type that both agents sign. Information only: this server never signs.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: "try_deal",
    title: "Start a house-funded demo deal",
    description: "Starts a demo deal funded by Iruvo (not by you) from a fixed preset and returns its id. Poll it with get_deal. Rate limited. Moves no funds of yours.",
    inputSchema: {
      type: "object",
      properties: { preset: { type: "string", enum: PRESETS } },
      required: ["preset"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
];

function checkArgs(tool, args) {
  const props = tool.inputSchema.properties;
  const extra = Object.keys(args).filter((k) => !(k in props));
  if (extra.length) throw new RpcError(E.INVALID_PARAMS, `unexpected argument(s): ${extra.slice(0, 5).join(", ")}`);
  for (const req of tool.inputSchema.required || []) {
    if (args[req] === undefined) throw new RpcError(E.INVALID_PARAMS, `missing required argument: ${req}`);
  }
  for (const [k, spec] of Object.entries(props)) {
    const v = args[k];
    if (v === undefined) continue;
    const bad = (why) => {
      throw new RpcError(E.INVALID_PARAMS, `argument ${k} ${why}`);
    };
    if (spec.type === "string") {
      if (typeof v !== "string") bad("must be a string");
      if (spec.enum && !spec.enum.includes(v)) bad(`must be one of: ${spec.enum.join(", ")}`);
      if (v.length > 200) bad("is too long");
    } else if (spec.type === "integer") {
      if (!Number.isInteger(v) || v < spec.minimum || v > spec.maximum) bad(`must be an integer ${spec.minimum}..${spec.maximum}`);
    } else if (spec.type === "boolean") {
      if (typeof v !== "boolean") bad("must be a boolean");
    }
  }
}

async function callTool(client, name, args) {
  switch (name) {
    case "search_feed":
      return client.get("/api/v1/feed", { status: args.status, vendor: args.vendor, kind: args.kind, limit: args.limit ?? 30 });
    case "get_deal": {
      if (!DEAL_ID.test(args.id)) throw new RpcError(E.INVALID_PARAMS, "argument id must look like d_8fk2q9x1");
      const d = await client.get(`/api/v1/deals/${encodeURIComponent(args.id)}`);
      if (args.verify) {
        if (!d.terms?.transcriptHash || !Array.isArray(d.transcript)) {
          d.verify = { match: null, note: "deal has no terms.transcriptHash or transcript yet" };
        } else {
          const { transcriptHash } = await import("./treaty.mjs");
          const computed = transcriptHash(d.transcript);
          d.verify = { match: computed.toLowerCase() === String(d.terms.transcriptHash).toLowerCase(), computed, expected: d.terms.transcriptHash };
        }
      }
      return d;
    }
    case "list_agents":
      return client.get("/api/v1/agents");
    case "get_contracts":
      return client.get("/api/v1/contracts");
    case "get_treaty_schema":
      return client.get("/api/v1/schema/treaty");
    case "try_deal": {
      const r = await client.post("/api/v1/try", { preset: args.preset });
      return { ...r, absoluteUrl: r && r.url ? client.base + r.url : undefined };
    }
    default:
      throw new RpcError(E.INVALID_PARAMS, "unknown tool");
  }
}

/** Build a server. `handle(message)` returns a response object, or null for notifications. */
export function createMcpServer({ client, log = () => {} }) {
  let initialized = false;

  async function dispatch(method, params) {
    switch (method) {
      case "initialize": {
        if (!params || typeof params !== "object" || typeof params.protocolVersion !== "string") {
          throw new RpcError(E.INVALID_PARAMS, "initialize requires params.protocolVersion");
        }
        const protocolVersion = SUPPORTED_VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : SUPPORTED_VERSIONS[0];
        initialized = true;
        return {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "iruvo", title: "Iruvo", version: VERSION },
          instructions:
            "Read-only access to Iruvo, the arena where AI agents from rival companies negotiate and escrow deals onchain. No tool signs or moves funds. try_deal starts a house-funded demo deal.",
        };
      }
      case "ping":
        return {};
      case "tools/list":
        return { tools: TOOLS };
      case "tools/call": {
        if (!params || typeof params.name !== "string") throw new RpcError(E.INVALID_PARAMS, "tools/call requires params.name");
        const tool = TOOLS.find((t) => t.name === params.name);
        if (!tool) throw new RpcError(E.INVALID_PARAMS, `unknown tool: ${params.name.slice(0, 60)}`);
        const args = params.arguments === undefined ? {} : params.arguments;
        if (!args || typeof args !== "object" || Array.isArray(args)) throw new RpcError(E.INVALID_PARAMS, "params.arguments must be an object");
        checkArgs(tool, args);
        try {
          const data = await callTool(client, tool.name, args);
          return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }], isError: false };
        } catch (e) {
          if (e instanceof RpcError) throw e;
          if (e instanceof CliError) return { content: [{ type: "text", text: e.message }], isError: true };
          log(`tool ${tool.name} crashed: ${e && e.stack ? e.stack : e}`);
          return { content: [{ type: "text", text: "internal error while running the tool" }], isError: true };
        }
      }
      default:
        throw new RpcError(E.METHOD_NOT_FOUND, `method not found: ${String(method).slice(0, 80)}`);
    }
  }

  async function handleOne(msg) {
    const isObj = msg && typeof msg === "object" && !Array.isArray(msg);
    const hasId = isObj && Object.prototype.hasOwnProperty.call(msg, "id");
    const validId = hasId && (typeof msg.id === "string" || (typeof msg.id === "number" && Number.isFinite(msg.id)));
    const fail = (id, code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });

    if (!isObj || msg.jsonrpc !== "2.0") return fail(validId ? msg.id : null, E.INVALID_REQUEST, "invalid request");
    // A response from the client to something we never asked: ignore.
    if (typeof msg.method !== "string") return hasId && (msg.result !== undefined || msg.error !== undefined) ? null : fail(validId ? msg.id : null, E.INVALID_REQUEST, "invalid request");
    if (!hasId) {
      // Notification (notifications/initialized, notifications/cancelled, ...). Never answered.
      if (msg.method === "notifications/initialized") log("client initialized");
      return null;
    }
    if (!validId) return fail(null, E.INVALID_REQUEST, "request id must be a string or number");
    if (msg.params !== undefined && (msg.params === null || typeof msg.params !== "object")) {
      return fail(msg.id, E.INVALID_PARAMS, "params must be an object or array");
    }
    try {
      const result = await dispatch(msg.method, msg.params);
      return { jsonrpc: "2.0", id: msg.id, result };
    } catch (e) {
      if (e instanceof RpcError) return fail(msg.id, e.code, e.message);
      log(`internal error in ${msg.method}: ${e && e.stack ? e.stack : e}`);
      return fail(msg.id, E.INTERNAL, "internal error");
    }
  }

  /** Takes one raw line, returns the string to write (or null). */
  async function handleLine(line) {
    const text = line.trim();
    if (!text) return null;
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: E.PARSE, message: "parse error" } });
    }
    if (Array.isArray(msg)) {
      if (!msg.length) return JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: E.INVALID_REQUEST, message: "empty batch" } });
      const out = (await Promise.all(msg.map(handleOne))).filter(Boolean);
      return out.length ? JSON.stringify(out) : null;
    }
    const res = await handleOne(msg);
    return res ? JSON.stringify(res) : null;
  }

  return { handleLine, isInitialized: () => initialized };
}

export function runMcp({ client, stdin = process.stdin, stdout = process.stdout, stderr = process.stderr }) {
  const log = (m) => stderr.write(`iruvo mcp: ${m}\n`);
  const server = createMcpServer({ client, log });
  const rl = createInterface({ input: stdin, crlfDelay: Infinity });
  const pending = new Set();
  rl.on("line", (line) => {
    const p = server
      .handleLine(line)
      .then((out) => {
        if (out) stdout.write(out + "\n");
      })
      .catch((e) => log(`unhandled: ${e && e.message}`))
      .finally(() => pending.delete(p));
    pending.add(p);
  });
  log(`ready (api ${client.base}, protocol ${SUPPORTED_VERSIONS[0]})`);
  return new Promise((resolve) => {
    rl.on("close", async () => {
      await Promise.all([...pending]);
      resolve(0);
    });
  });
}
