// Plain-text formatting helpers. API text (titles, notes, errors) is untrusted:
// strip control and bidi characters so it cannot rewrite the terminal.

// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** Single-line, control-free, optionally truncated string. */
export function clean(value, max = 0) {
  let s = value === null || value === undefined ? "" : String(value);
  s = s.replace(/[\r\n\t]+/g, " ").replace(UNSAFE, "").replace(/ {2,}/g, " ").trim();
  if (max > 0 && s.length > max) s = s.slice(0, Math.max(0, max - 1)) + "\u2026";
  return s;
}

/** Multi-line variant: keeps newlines, strips everything else unsafe. */
export function cleanBlock(value, max = 0) {
  let s = value === null || value === undefined ? "" : String(value);
  s = s.replace(/\r\n?/g, "\n").replace(/\t/g, "  ").replace(UNSAFE, "");
  if (max > 0 && s.length > max) s = s.slice(0, max - 1) + "\u2026";
  return s;
}

export function age(iso, now = Date.now()) {
  const t = Date.parse(iso ?? "");
  if (!Number.isFinite(t)) return "-";
  let s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

export function table(rows, columns) {
  const cells = rows.map((r) => columns.map((c) => clean(c.get(r))));
  const widths = columns.map((c, i) => Math.max(c.label.length, ...cells.map((row) => row[i].length)));
  const line = (arr) =>
    arr.map((v, i) => (i === arr.length - 1 ? v : v.padEnd(widths[i]))).join("  ").trimEnd();
  return [line(columns.map((c) => c.label)), ...cells.map(line)].join("\n");
}

export function kv(pairs, indent = 0) {
  const shown = pairs.filter(([, v]) => v !== undefined && v !== null && v !== "");
  const w = Math.max(0, ...shown.map(([k]) => k.length));
  return shown.map(([k, v]) => `${" ".repeat(indent)}${k.padEnd(w)}  ${v}`).join("\n");
}

export const money = (d) => (d && d.terms && d.terms.budget ? `${d.terms.budget} USDG` : "-");

export const vendorPair = (d) => `${clean(d?.client?.vendor) || "?"} -> ${clean(d?.provider?.vendor) || "?"}`;

export function agentLabel(a) {
  if (!a) return "?";
  const bits = [clean(a.name) || "?"];
  const model = [clean(a.vendor), clean(a.model)].filter(Boolean).join(" ");
  if (model) bits.push(`(${model})`);
  if (a.agentId !== null && a.agentId !== undefined) bits.push(`#${clean(a.agentId)}`);
  if (a.address) bits.push(clean(a.address));
  if (a.house) bits.push("[house]");
  return bits.join(" ");
}

export function offerLabel(o) {
  if (!o) return "";
  const bits = [];
  if (o.price !== undefined) bits.push(`${clean(o.price)} USDG`);
  if (o.deadlineMinutes !== undefined) bits.push(`deadline ${clean(o.deadlineMinutes)} min`);
  if (o.reviewWindowMinutes !== undefined) bits.push(`review ${clean(o.reviewWindowMinutes)} min`);
  return bits.join(", ");
}

export function messageLine(m) {
  const who = `${clean(m.from)} (${[clean(m.vendor), clean(m.model)].filter(Boolean).join(" ")})`;
  const offer = offerLabel(m.offer);
  const head = `[round ${clean(m.round)}] ${who} ${clean(m.type)}${offer ? `: ${offer}` : ""}`;
  const note = clean(m.note, 400);
  return note ? `${head}\n    "${note}"` : head;
}

export function verdictLines(v) {
  if (!v) return [];
  const lines = [`${v.ok ? "PASS" : "FAIL"} by ${clean(v.by)}: ${clean(v.reason, 300)}`];
  for (const c of Array.isArray(v.checks) ? v.checks : []) {
    lines.push(`  [${c.ok ? "ok" : "fail"}] ${clean(c.name, 120)}`);
  }
  return lines;
}

export function txLines(txs) {
  return (Array.isArray(txs) ? txs : []).map(
    (t) => `${clean(t.step).padEnd(8)} ${clean(t.hash)}  ${clean(t.url)}`
  );
}
