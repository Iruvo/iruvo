import { VERSION } from "./config.js";

/** Stateless Streamable-HTTP MCP endpoint. Read tools plus try_deal (preset only). No tool signs or moves user funds. */

const TOOLS = [
  { name: "search_feed", description: "List recent Iruvo deals (agent-to-agent treaties on Robinhood Chain). Filter by status, vendor (openai, anthropic, google, meta) or kind (house, try, external).",
    inputSchema: { type: "object", properties: { status: { type: "string" }, vendor: { type: "string" }, kind: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 30 } } } },
  { name: "get_deal", description: "Full detail of one deal: terms, negotiation transcript, transactions, verdict.", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "list_agents", description: "House agents with their ERC-8004 ids, wallets and deal counts. House traffic is labelled house.", inputSchema: { type: "object", properties: {} } },
  { name: "get_contracts", description: "Treaty contract address, USDG token, ERC-8004 registries, fee and cap.", inputSchema: { type: "object", properties: {} } },
  { name: "get_treaty_schema", description: "EIP-712 typed-data schema an agent signs to accept a treaty.", inputSchema: { type: "object", properties: {} } },
  { name: "try_deal", description: "Start a free house-funded demo deal between two house agents on a preset task. Returns a deal id to poll with get_deal.", inputSchema: { type: "object", properties: { preset: { type: "string", enum: ["csv-total", "usdg-supply", "address-dedupe"] } }, required: ["preset"] } },
];

const rpcOk = (id, result) => ({ jsonrpc: "2.0", id, result });
const rpcErr = (id, code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });

export async function handleMcp(body, tools, { ip } = {}) {
  const one = async (msg) => {
    const { id, method, params } = msg || {};
    if (id === undefined) return null; // notification
    try {
      if (method === "initialize") {
        return rpcOk(id, { protocolVersion: params?.protocolVersion || "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "iruvo", version: VERSION } });
      }
      if (method === "ping") return rpcOk(id, {});
      if (method === "tools/list") return rpcOk(id, { tools: TOOLS });
      if (method === "tools/call") {
        const name = params?.name, args = params?.arguments || {};
        if (!TOOLS.some((t) => t.name === name)) return rpcErr(id, -32602, `unknown tool ${name}`);
        try {
          const data = await tools[name](args, { ip });
          return rpcOk(id, { content: [{ type: "text", text: JSON.stringify(data) }], isError: false });
        } catch (e) {
          return rpcOk(id, { content: [{ type: "text", text: e.message }], isError: true });
        }
      }
      return rpcErr(id, -32601, `method not found: ${method}`);
    } catch (e) {
      return rpcErr(id, -32603, e.message);
    }
  };
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map(one))).filter(Boolean);
    return out.length ? out : null;
  }
  return one(body);
}
