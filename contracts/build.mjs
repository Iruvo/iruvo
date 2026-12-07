// Compiles IruvoTreaty (same settings as pons-preflight/verify-sourcify.mjs) and the test mocks.
// node build.mjs  ->  build/IruvoTreaty.json, build/IruvoTreaty.standard-input.json, build/mocks/*.json
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const solc = createRequire(import.meta.url)("solc");

const settings = {
  optimizer: { enabled: true, runs: 200 },
  viaIR: true,
  evmVersion: "cancun",
  outputSelection: { "*": { "*": ["abi", "evm.bytecode.object", "evm.deployedBytecode.object", "metadata"] } },
};

function compile(file, names, outDir) {
  const fileName = path.basename(file);
  const input = { language: "Solidity", sources: { [fileName]: { content: fs.readFileSync(file, "utf8") } }, settings };
  const out = JSON.parse(solc.compile(JSON.stringify(input)));
  for (const e of out.errors || []) if (e.severity === "warning") console.warn(e.formattedMessage);
  const errs = (out.errors || []).filter((e) => e.severity === "error");
  if (errs.length) throw new Error(errs.map((e) => e.formattedMessage).join("\n"));
  fs.mkdirSync(outDir, { recursive: true });
  for (const name of names) {
    const c = out.contracts[fileName][name];
    if (!c) throw new Error(`${name} not found in ${fileName}`);
    fs.writeFileSync(path.join(outDir, `${name}.json`), JSON.stringify({ abi: c.abi, bytecode: "0x" + c.evm.bytecode.object }, null, 2));
    console.log(`${name}: runtime ${c.evm.deployedBytecode.object.length / 2} bytes`);
  }
  return input;
}

const buildDir = path.join(HERE, "build");
const input = compile(path.join(HERE, "IruvoTreaty.sol"), ["IruvoTreaty"], buildDir);
fs.writeFileSync(path.join(buildDir, "IruvoTreaty.standard-input.json"), JSON.stringify(input, null, 2));
compile(path.join(HERE, "test", "Mocks.sol"), ["MockUSDG", "MockIdentity", "MockReputation", "MockWallet"], path.join(buildDir, "mocks"));
console.log("solc", solc.version());
