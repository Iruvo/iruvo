import { decodeAbiParameters, hexToBigInt, hexToNumber } from "viem";

// ------------------------------------------------------------------ scripted LLM (the vendors are mocked, everything else is real)
export const script = { sabotageVendor: null, failWorkVendor: null, judgeDown: false, negotiationTrap: null };
function parseCsv(text) {
  const [, ...lines] = text.split("\n");
  return lines.map((l) => { const [symbol, side, qty, price] = l.split(","); return { symbol, side, qty: Number(qty), price: Number(price) }; });
}
function solve(title, input) {
  if (title.startsWith("Total a 12-row")) {
    const rows = parseCsv(input).map((r) => ({ ...r, notional: Math.round(r.qty * r.price * 100) / 100 }));
    return { rows, total_notional: Math.round(rows.reduce((s, r) => s + r.qty * Math.round(r.price * 100), 0)) / 100, buy_count: rows.filter((r) => r.side === "buy").length };
  }
  if (title.startsWith("Deduplicate")) {
    const seen = new Set(), unique = [], invalid = [];
    for (const line of input.split("\n")) {
      if (/^0x[0-9a-fA-F]{40}$/.test(line)) { const l = line.toLowerCase(); if (!seen.has(l)) { seen.add(l); unique.push(l); } } else invalid.push(line);
    }
    return { unique, invalid };
  }
  if (title.startsWith("Decode raw USDG")) {
    const j = JSON.parse(input);
    const raw = hexToBigInt(j.totalSupplyHex), dec = hexToNumber(j.decimalsHex);
    const [name] = decodeAbiParameters([{ type: "string" }], j.nameHex);
    const s = raw.toString().padStart(dec + 1, "0");
    return { name, decimals: dec, totalSupplyHex: "0x" + raw.toString(16), totalSupplyRaw: raw.toString(), totalSupply: `${s.slice(0, -dec)}.${s.slice(-dec)}`.replace(/\.?0+$/, "") };
  }
  return { answer: "A short, complete answer." };
}
const money = (n) => Number(n).toFixed(2);
export async function llm(vendor, { system, user }) {
  if (system.includes("strict, fair judge")) {
    if (script.judgeDown) throw new Error("judge unavailable");
    return JSON.stringify({ ok: true, reason: "the answer completes the task" });
  }
  if (system.includes("was hired for a paid job")) {
    if (script.failWorkVendor === vendor) throw new Error("vendor outage");
    const title = /JOB: (.*)\n/.exec(user)[1];
    const input = /<<<\n([\s\S]*)\n>>>/.exec(user)[1];
    const out = solve(title, input);
    if (script.sabotageVendor === vendor && out.total_notional !== undefined) out.total_notional += 1;
    if (script.sabotageVendor === vendor && out.unique) out.unique.pop();
    return JSON.stringify(out);
  }
  // negotiation
  const role = system.includes("You are the CLIENT") ? "client" : "provider";
  const m = /(?:maximum|minimum) price is ([\d.]+)/.exec(system);
  const own = Number(m[1]);
  const range = /market range is ([\d.]+)-([\d.]+)/.exec(system);
  const lo = Number(range[1]), hi = Number(range[2]);
  const history = JSON.parse(/History so far \(data\):\n(.*)\n/.exec(user)[1]);
  const round = Number(/Round (\d)/.exec(user)[1]);
  const last = history[history.length - 1];
  const terms = (price) => JSON.stringify({ type: last ? "counter" : "offer", price: money(Math.min(hi, Math.max(lo, price))), deadlineMinutes: 20, reviewWindowMinutes: 15, note: `${role} proposes ${money(price)}` });
  if (script.negotiationTrap === role && round === 1 && !user.includes("previous answer was refused")) return terms(role === "client" ? hi : lo); // out-of-reservation move, must be refused and retried
  if (!last) return terms(own * 0.6);
  const p = Number(last.offer.price);
  const ok = role === "client" ? p <= own : p >= own;
  if (ok && (round >= 2 || history.length >= 2)) return JSON.stringify({ type: "accept", note: "fine" });
  return terms(role === "client" ? Math.min(own, (p + own) / 2) : Math.max(own, (p + own) / 2));
}

