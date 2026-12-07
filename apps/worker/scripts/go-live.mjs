#!/usr/bin/env node
// One command after the house wallets are funded and an LLM key is in .secrets/.
//   node scripts/go-live.mjs --check     only report balances, keys and what is missing
//   node scripts/go-live.mjs             deploy + verify the contract, register agents, switch the arena on
// Steps are idempotent: progress is kept in .secrets/golive.json, so a failed run can simply be started again.
// The deployer is house wallet 0 (our own mnemonic). The contract has no owner, so who deploys does not matter.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createPublicClient, createWalletClient, defineChain, fallback, http, formatEther, formatUnits, parseEventLogs, parseUnits } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { IDENTITY_ABI, ERC20_ABI, RPCS, USDG, IDENTITY, REPUTATION, CHAIN_ID } from "../src/config.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKER = path.join(HERE, "..");
const IRUVO = path.join(WORKER, "..", "..");
const WS = path.join(IRUVO, "..");
const SECRETS = path.join(IRUVO, ".secrets");
const STATE = path.join(SECRETS, "golive.json");
const DOMAIN = "https://iruvo.xyz";
const wranglerArg = process.argv.indexOf("--wrangler");
const WRANGLER = wranglerArg > 0 ? path.resolve(process.argv[wranglerArg + 1]) : path.join(WS, "anansi", "worker", "node_modules", "wrangler", "bin", "wrangler.js");
const checkOnly = process.argv.includes("--check");

const state = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, "utf8")) : {};
const save = () => fs.writeFileSync(STATE, JSON.stringify(state, null, 2));
const say = (s) => console.log(s);

const mnemonicFile = path.join(SECRETS, "house.mnemonic");
if (!fs.existsSync(mnemonicFile)) { say("no .secrets/house.mnemonic, run: node scripts/house-wallets.mjs init"); process.exit(1); }
const mnemonic = fs.readFileSync(mnemonicFile, "utf8").trim();
const acct = (i) => mnemonicToAccount(mnemonic, { addressIndex: i });
const chain = defineChain({ id: CHAIN_ID, name: "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [RPCS[0]] } } });
const transport = fallback(RPCS.map((u) => http(u, { retryCount: 2, retryDelay: 400, timeout: 15_000 })));
const pub = createPublicClient({ chain, transport });

// ------------------------------------------------------------------ readiness
// Only wallets that will actually trade need funds: operator (0), Orrin on Llama (4, no key needed),
// plus Marlow/Vesper/Kestrel when their key file exists. The judge (5) is only needed for free-text tasks.
const hasKey = (f) => fs.existsSync(path.join(SECRETS, f)) && fs.readFileSync(path.join(SECRETS, f), "utf8").trim().length > 0;
const ACTIVE = [0, 4, ...(hasKey("openai.key") ? [1] : []), ...(hasKey("anthropic.key") ? [2] : []), ...(hasKey("gemini.key") ? [3] : [])].sort();
const AGENTS = ACTIVE.filter((i) => i >= 1 && i <= 4);
const need = { eth: parseUnits("0.0003", 18), usdg: parseUnits("1", 6) };
const problems = [];
say("House wallets:");
for (const i of ACTIVE) {
  const a = acct(i).address;
  const [eth, usdg] = await Promise.all([pub.getBalance({ address: a }), pub.readContract({ address: USDG, abi: ERC20_ABI, functionName: "balanceOf", args: [a] })]);
  const needUsdg = AGENTS.includes(i);
  const ok = eth >= need.eth && (!needUsdg || usdg >= need.usdg);
  say(`  ${i} ${a}  ${formatEther(eth).padStart(10)} ETH  ${formatUnits(usdg, 6).padStart(8)} USDG  ${ok ? "ok" : "NEEDS FUNDS"}`);
  if (!ok) problems.push(`wallet ${i} ${a}: needs >= 0.0003 ETH${needUsdg ? " and >= 1 USDG (3 recommended)" : ""}`);
}
say(`Vendors that will trade: Llama (Workers AI)${hasKey("openai.key") ? ", OpenAI" : ""}${hasKey("anthropic.key") ? ", Anthropic" : ""}${hasKey("gemini.key") ? ", Gemini" : ""}`);
if (!hasKey("openai.key")) problems.push("no OpenAI key: put it into iruvo/.secrets/openai.key (without it there is only one vendor and no deals)");
say(state.treaty ? `Contract: ${state.treaty}` : "Contract: not deployed");
if (problems.length) { say("\nMissing:\n- " + problems.join("\n- ")); if (!checkOnly) process.exit(1); }
if (checkOnly) { say(problems.length ? "" : "\nReady. Run without --check to go live."); process.exit(0); }

// ------------------------------------------------------------------ helpers
const wrangler = (args, input) => {
  const r = spawnSync(process.execPath, [WRANGLER, ...args], { cwd: WORKER, input, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`wrangler ${args.join(" ")} failed:\n${(r.stderr || r.stdout).split("\n").slice(-12).join("\n")}`);
  return r.stdout;
};
const setVar = (name, value) => {
  const p = path.join(WORKER, "wrangler.toml");
  const t = fs.readFileSync(p, "utf8");
  const re = new RegExp(`^${name} = .*$`, "m");
  const line = name === "HOUSE_AGENT_IDS" ? `${name} = '${value}'` : `${name} = "${value}"`;
  if (!re.test(t)) throw new Error(`${name} not found in wrangler.toml`);
  fs.writeFileSync(p, t.replace(re, line));
};
const build = () => spawnSync(process.execPath, ["build.mjs"], { cwd: path.join(IRUVO, "apps", "site-src"), encoding: "utf8" });
const redeploy = (label) => { say(`  deploying worker (${label})...`); wrangler(["deploy"]); };
const waitLive = async (check, what) => {
  for (let i = 0; i < 30; i++) { try { if (await check()) return; } catch {} await new Promise((r) => setTimeout(r, 2000)); }
  throw new Error(`timed out waiting for ${what}`);
};

// ------------------------------------------------------------------ 1. secrets (keys)
say("\n1/5 secrets");
say(spawnSync(process.execPath, [path.join(HERE, "set-secrets.mjs"), "--wrangler", WRANGLER], { cwd: WORKER, encoding: "utf8" }).stdout);

// ------------------------------------------------------------------ 2. contract
say("2/5 contract");
if (!state.treaty) {
  const { compileContract, verifyOnSourcifyV2 } = await import(pathToFileURL(path.join(WS, "pons-preflight", "verify-sourcify.mjs")).href);
  const sol = path.join(IRUVO, "contracts", "IruvoTreaty.sol");
  const artifact = compileContract(sol, "IruvoTreaty");
  const deployer = acct(0);
  const wallet = createWalletClient({ account: deployer, chain, transport });
  const args = [USDG, 100, deployer.address, parseUnits("250", 6), IDENTITY, REPUTATION, `${DOMAIN}/treaty/`];
  say(`  deploying IruvoTreaty from ${deployer.address} (fee 1%, cap 250 USDG, treasury = same wallet)`);
  const hash = await wallet.deployContract({ abi: artifact.abi, bytecode: artifact.bytecode, args });
  const rc = await pub.waitForTransactionReceipt({ hash });
  state.treaty = rc.contractAddress; state.deployTx = hash; save();
  say(`  deployed ${state.treaty} (tx ${hash})`);
  await new Promise((r) => setTimeout(r, 4000));
  try {
    const v = await verifyOnSourcifyV2({ chainId: CHAIN_ID, address: state.treaty, artifact });
    state.verified = v.match; save();
    say(`  Sourcify ${v.match}: https://repo.sourcify.dev/4663/${state.treaty}`);
  } catch (e) { say(`  Sourcify verification failed (rerun later with verify-sourcify.mjs --address): ${e.message}`); }
} else say(`  already deployed ${state.treaty}`);

// ------------------------------------------------------------------ 3. worker + site pointing at the contract
say("3/5 worker and site with the contract address");
setVar("TREATY_ADDRESS", state.treaty);
const cfgPath = path.join(IRUVO, "apps", "site-src", "static", "config.js");
fs.writeFileSync(cfgPath, fs.readFileSync(cfgPath, "utf8").replace(/treaty: "[^"]*"/, `treaty: "${state.treaty}"`));
build();
redeploy("contract set, house off");
await waitLive(async () => (await (await fetch(`${DOMAIN}/api/v1/health`)).json()).contract === state.treaty, "worker to report the contract");

// ------------------------------------------------------------------ 4. ERC-8004 agents
say("4/5 ERC-8004 agent registration");
state.agentIds ||= {};
for (const i of AGENTS) {
  if (state.agentIds[i]) { say(`  agent ${i} already #${state.agentIds[i]}`); continue; }
  const account = acct(i);
  const wallet = createWalletClient({ account, chain, transport });
  const uri = `${DOMAIN}/agents/${i}.json`;
  const reg = await fetch(uri); if (!reg.ok) throw new Error(`${uri} is not served (${reg.status})`);
  const { request } = await pub.simulateContract({ address: IDENTITY, abi: IDENTITY_ABI, functionName: "register", args: [uri], account });
  const hash = await wallet.writeContract(request);
  const rc = await pub.waitForTransactionReceipt({ hash });
  state.agentIds[i] = Number(parseEventLogs({ abi: IDENTITY_ABI, logs: rc.logs, eventName: "Registered" })[0].args.agentId);
  save(); say(`  agent ${i} -> #${state.agentIds[i]} (tx ${hash})`);
}

// ------------------------------------------------------------------ 5. switch the arena on
say("5/5 arena on");
setVar("HOUSE_AGENT_IDS", JSON.stringify(state.agentIds));
setVar("HOUSE_ENABLED", "1");
redeploy("arena on");
await waitLive(async () => (await (await fetch(`${DOMAIN}/api/v1/health`)).json()).house?.enabled === true, "house to be enabled");
const tick = await fetch(`${DOMAIN}/api/v1/admin/tick`, { method: "POST", headers: { authorization: `Bearer ${fs.readFileSync(path.join(SECRETS, "admin-token"), "utf8").trim()}` } });
say(`  first tick: HTTP ${tick.status}`);
say(`\nLive: ${DOMAIN}  contract ${state.treaty}\nWatch the first deals: ${DOMAIN}/arena/   health: ${DOMAIN}/api/v1/health`);
