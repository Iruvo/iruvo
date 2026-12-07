// Reads static/config.js (the same file the browser loads) so build-time and run-time values cannot drift.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const CFG = new Function("window", `${fs.readFileSync(path.join(HERE, "static", "config.js"), "utf8")}; return window.IRUVO_CONFIG;`)({});
export const isAddr = (a) => /^0x[a-fA-F0-9]{40}$/.test(a || "");
export const CA_SET = isAddr(CFG.ca);
export const TREATY_SET = isAddr(CFG.treaty);
export const NPM_SET = !!CFG.npmPackage;
export const EXPLORER = (CFG.explorer || "https://robinhoodchain.blockscout.com").replace(/\/$/, "");
export const PONS_URL = CFG.ponsUrl || (CA_SET ? `https://ponsfamily.com/launchpad/${CFG.ca}` : "");
export const KNOWN = {
  token: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
  identity: "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432",
  reputation: "0x8004BAa17C55a88189AE136b182e5fdA19dE9b63",
};
