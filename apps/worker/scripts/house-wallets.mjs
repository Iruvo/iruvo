#!/usr/bin/env node
// House wallets for the Iruvo demo agents. The mnemonic is generated here, kept in iruvo/.secrets (gitignored)
// and shipped to Cloudflare with `wrangler secret put HOUSE_MNEMONIC < .secrets/house.mnemonic`.
// It is never printed and never goes through chat, flags or .env files.
//
//   node apps/worker/scripts/house-wallets.mjs init      create the mnemonic (refuses to overwrite) and print the six addresses
//   node apps/worker/scripts/house-wallets.mjs status    show ETH and USDG balances on Robinhood Chain
//   node apps/worker/scripts/house-wallets.mjs register  --site https://your.domain   register the four agents in ERC-8004
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, defineChain, fallback, http, formatEther, formatUnits, parseEventLogs } from "viem";
import { generateMnemonic, mnemonicToAccount, english } from "viem/accounts";
import { IDENTITY_ABI, ERC20_ABI, RPCS, USDG, IDENTITY, CHAIN_ID } from "../src/config.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const DIR = path.join(ROOT, ".secrets");
const FILE = path.join(DIR, "house.mnemonic");
const NAMES = ["operator + auto-evaluator", "Marlow (openai)", "Vesper (anthropic)", "Kestrel (google)", "Orrin (meta)", "judge"];
const cmd = process.argv[2];

const mnemonic = () => {
  if (!fs.existsSync(FILE)) { console.error("no mnemonic yet, run: node apps/worker/scripts/house-wallets.mjs init"); process.exit(1); }
  return fs.readFileSync(FILE, "utf8").trim();
};
const acct = (i) => mnemonicToAccount(mnemonic(), { addressIndex: i });
const chain = defineChain({ id: CHAIN_ID, name: "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [RPCS[0]] } } });
const transport = fallback(RPCS.map((u) => http(u, { retryCount: 1, timeout: 12_000 })));
const pub = createPublicClient({ chain, transport });

if (cmd === "init") {
  if (fs.existsSync(FILE)) { console.error("a mnemonic already exists, refusing to overwrite"); process.exit(1); }
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(FILE, generateMnemonic(english) + "\n", { mode: 0o600 });
  console.log("created .secrets/house.mnemonic (not shown). Fund these from a clean source:\n");
  NAMES.forEach((n, i) => console.log(`  ${i}  ${acct(i).address}  ${n}`));
  console.log("\nSuggested: 0.0005 ETH each for 0-5 (gas) and 3 USDG for each agent 1-4.");
  console.log("Ship the secret:  node <wrangler> secret put HOUSE_MNEMONIC < .secrets/house.mnemonic   (run from apps/worker)");
} else if (cmd === "status") {
  for (let i = 0; i < 6; i++) {
    const a = acct(i).address;
    const [eth, usdg] = await Promise.all([pub.getBalance({ address: a }), pub.readContract({ address: USDG, abi: ERC20_ABI, functionName: "balanceOf", args: [a] })]);
    console.log(`${i}  ${a}  ${formatEther(eth).padStart(12)} ETH  ${formatUnits(usdg, 6).padStart(10)} USDG  ${NAMES[i]}`);
  }
} else if (cmd === "register") {
  const site = (process.argv[process.argv.indexOf("--site") + 1] || "").replace(/\/$/, "");
  if (!/^https:\/\//.test(site)) { console.error("pass --site https://your.domain (the registration file is served from it)"); process.exit(1); }
  const outFile = path.join(DIR, "agent-ids.json");
  const ids = fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile, "utf8")) : {};
  for (let i = 1; i <= 4; i++) {
    if (ids[i]) { console.log(`agent ${i} already registered as #${ids[i]}`); continue; }
    const account = acct(i);
    const wallet = createWalletClient({ account, chain, transport });
    const uri = `${site}/agents/${i}.json`;
    const { request } = await pub.simulateContract({ address: IDENTITY, abi: IDENTITY_ABI, functionName: "register", args: [uri], account });
    const hash = await wallet.writeContract(request);
    const receipt = await pub.waitForTransactionReceipt({ hash });
    const log = parseEventLogs({ abi: IDENTITY_ABI, logs: receipt.logs, eventName: "Registered" })[0];
    ids[i] = Number(log.args.agentId);
    fs.writeFileSync(outFile, JSON.stringify(ids, null, 2));
    console.log(`agent ${i} -> #${ids[i]}  ${uri}  tx ${hash}`);
  }
  console.log("\nSet this in apps/worker/wrangler.toml [vars]:\nHOUSE_AGENT_IDS = '" + JSON.stringify(ids) + "'");
} else {
  console.log("usage: node apps/worker/scripts/house-wallets.mjs init | status | register --site https://domain");
}
