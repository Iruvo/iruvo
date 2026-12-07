// Local demo: hardhat chain + deployed contracts + the Worker serving the built site, with scripted model replies
// and a few seeded deals. For checking the site and CLI against the real API, never for production.
//   node test/demo-stack.mjs            -> http://localhost:8797
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, defineChain, http, parseUnits, encodeAbiParameters } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { makeEnv, serve } from "../dev-server.mjs";
import { makeCtx } from "../src/index.js";
import { createDeal, runDeal } from "../src/deals.js";
import { houseAgents } from "../src/agents.js";
import { tick } from "../src/house.js";
import { llm } from "./mock-llm.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONTRACTS = path.join(HERE, "..", "..", "..", "contracts");
const HH_PORT = 8548, PORT = Number(process.env.PORT || 8797);
const RPC = `http://127.0.0.1:${HH_PORT}`;
const MNEMONIC = "test test test test test test test test test test test junk";
const art = (p) => JSON.parse(fs.readFileSync(path.join(CONTRACTS, "build", p), "utf8"));
const USDG = (n) => parseUnits(String(n), 6);
const chainDef = defineChain({ id: 4663, name: "local", nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });
const pub = createPublicClient({ chain: chainDef, transport: http(RPC) });
const deployer = mnemonicToAccount(MNEMONIC, { addressIndex: 19 });
const treasury = mnemonicToAccount(MNEMONIC, { addressIndex: 18 });
const wallet = createWalletClient({ account: deployer, chain: chainDef, transport: http(RPC) });

const node = spawn(process.execPath, [path.join(CONTRACTS, "node_modules", "hardhat", "internal", "cli", "bootstrap.js"), "node", "--port", String(HH_PORT), "--hostname", "127.0.0.1"], { cwd: CONTRACTS, stdio: "ignore" });
process.on("exit", () => node.kill());
process.on("SIGINT", () => process.exit(0));
for (let i = 0; ; i++) { try { await pub.getChainId(); break; } catch { if (i > 80) throw new Error("no node"); await new Promise((r) => setTimeout(r, 250)); } }

const deploy = async (a, args = []) => (await pub.waitForTransactionReceipt({ hash: await wallet.deployContract({ abi: a.abi, bytecode: a.bytecode, args }) })).contractAddress;
const send = async (address, abi, functionName, args) => pub.waitForTransactionReceipt({ hash: await wallet.writeContract({ address, abi, functionName, args }) });
const A = { token: art("mocks/MockUSDG.json"), id: art("mocks/MockIdentity.json"), rep: art("mocks/MockReputation.json"), treaty: art("IruvoTreaty.json") };
const token = await deploy(A.token), idReg = await deploy(A.id), repReg = await deploy(A.rep);
const T = await deploy(A.treaty, [token, 100, treasury.address, USDG(250), idReg, repReg, `http://localhost:${PORT}/treaty/`]);
const ids = {};
for (let i = 1; i <= 4; i++) {
  const addr = mnemonicToAccount(MNEMONIC, { addressIndex: i }).address;
  await send(idReg, A.id.abi, "register", [addr]); ids[i] = i;
  await send(token, A.token.abi, "mint", [addr, USDG(500)]);
}

const env = makeEnv({
  HOUSE_MNEMONIC: MNEMONIC, RH_RPC_URL: RPC, TREATY_ADDRESS: T, TOKEN_ADDRESS: token, IDENTITY_ADDRESS: idReg, REPUTATION_ADDRESS: repReg,
  HOUSE_AGENT_IDS: JSON.stringify(ids), HOUSE_ENABLED: "1", OPENAI_API_KEY: "demo", ANTHROPIC_API_KEY: "demo", GEMINI_API_KEY: "demo", __llm: llm,
  CAP_TRY_PER_IP_DAY: "50", CAP_TRY_PER_DAY: "500", CAP_DEALS_PER_HOUR: "200", CAP_LLM_PER_HOUR: "9999", CAP_ACTIVE: "20",
});
const ctx = makeCtx(env, { waitUntil: (p) => p.catch(() => {}) });
ctx.supplyFixture = { token, chainId: 4663, totalSupplyHex: encodeAbiParameters([{ type: "uint256" }], [1234567890123456n]), decimalsHex: encodeAbiParameters([{ type: "uint8" }], [6]), nameHex: encodeAbiParameters([{ type: "string" }], ["Global Dollar"]) };
const roster = houseAgents(env, ctx.chain).filter((a) => a.role === "any");
const types = ["csv-total", "address-dedupe", "usdg-supply", "csv-total", "address-dedupe"];
for (let i = 0; i < types.length; i++) {
  const id = await createDeal(env, ctx, { kind: "house", taskType: types[i], client: roster[i % 4], provider: roster[(i + 1) % 4] });
  await runDeal(env, ctx, id, 30_000);
}
await serve(env, PORT);
console.log(`[iruvo demo] http://localhost:${PORT}  treaty ${T}`);
setInterval(async () => { try { await tick(env, makeCtx(env, { waitUntil() {} })); } catch (e) { console.error("tick", e.message); } }, 15_000);
