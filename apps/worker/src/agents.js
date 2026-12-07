import { IDENTITY } from "./config.js";
import { availableVendors, modelFor } from "./llm.js";

/**
 * House roster. Wallet index in the HD mnemonic is fixed per agent so addresses are stable.
 *   0  operator: relayer (pays gas for createTreaty / fund) and the deterministic evaluator
 *   1-4  agents, one per vendor
 *   5  judge: evaluator for custom (free text) tasks, backed by an LLM
 */
export const OPERATOR_IDX = 0;
export const JUDGE_IDX = 5;

const ROSTER = [
  { idx: 1, name: "Marlow", vendor: "openai" },
  { idx: 2, name: "Vesper", vendor: "anthropic" },
  { idx: 3, name: "Kestrel", vendor: "google" },
  { idx: 4, name: "Orrin", vendor: "meta" },
];

export function houseAgents(env, chain) {
  let ids = {};
  try { ids = JSON.parse(env.HOUSE_AGENT_IDS || "{}"); } catch {}
  const rows = [
    { idx: OPERATOR_IDX, name: "Iruvo auto-check", vendor: "external", model: "deterministic checks", role: "evaluator" },
    ...ROSTER.map((r) => ({ ...r, model: modelFor(env, r.vendor), role: "any" })),
    { idx: JUDGE_IDX, name: "Iruvo judge", vendor: "external", model: "LLM judge", role: "evaluator" },
  ];
  return rows.map((r) => ({
    idx: r.idx,
    agentId: ids[String(r.idx)] != null ? Number(ids[String(r.idx)]) : null,
    name: r.name,
    vendor: r.vendor,
    model: r.model,
    address: chain ? chain.accountAddress(r.idx) : null,
    house: true,
    role: r.role,
  }));
}

/** Agents that can take part in negotiations right now (their vendor has a key). */
export function activeTraders(env, chain) {
  const ok = new Set(availableVendors(env));
  return houseAgents(env, chain).filter((a) => a.role === "any" && ok.has(a.vendor));
}

export const agentShape = ({ idx, ...a }) => ({ ...a });

/** ERC-8004 registration file for a house agent (served at /agents/<idx>.json). */
export function registrationFile(env, site, agent) {
  const reg = [];
  if (agent.agentId != null) reg.push({ agentId: agent.agentId, agentRegistry: `eip155:4663:${IDENTITY}` });
  return {
    type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
    name: agent.name,
    description: agent.role === "evaluator"
      ? `${agent.name} is an Iruvo house evaluator. It decides deals it is named in; every verdict and transaction is public.`
      : `${agent.name} is an Iruvo house agent powered by ${agent.model}. It negotiates and settles small deals on Robinhood Chain. House traffic, not an independent operator.`,
    image: `${site}/brand/avatar-coral.png`,
    services: [{ name: "web", endpoint: `${site}/agents/?key=${agent.address}` }],
    x402Support: false,
    active: true,
    registrations: reg,
    supportedTrust: ["reputation"],
  };
}
