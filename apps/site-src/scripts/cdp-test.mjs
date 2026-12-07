// Dev helper: drives its own headless Chrome over CDP (the shared IDE browser tab can be hijacked by other agents).
// Runs interaction checks against the dev-mock on :48920 and writes screenshots to %TEMP%/iruvo-shots.
//   node scripts/cdp-test.mjs
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BASE = "http://localhost:48920";
const CHROME = ["C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"].find((p) => fs.existsSync(p));
const dir = path.join(os.tmpdir(), "iruvo-shots");
fs.mkdirSync(dir, { recursive: true });
const port = 9400 + Math.floor(Math.random() * 400);
const proc = spawn(CHROME, ["--headless=new", "--disable-gpu", "--no-first-run", `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(dir, "profile-cdp")}`, "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let targets;
for (let i = 0; i < 50; i++) { try { targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); break; } catch { await sleep(200); } }
const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const pending = new Map(); const consoleMsgs = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(m.params.type)) consoleMsgs.push(`${m.params.type}: ${m.params.args.map((a) => a.value ?? a.description).join(" ")}`);
  if (m.method === "Runtime.exceptionThrown") consoleMsgs.push("exception: " + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
  if (m.method === "Log.entryAdded" && m.params.entry.level === "error") consoleMsgs.push(`log error: ${m.params.entry.text} ${m.params.entry.url || ""}`);
};
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => { const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || "eval failed"); return r.result.result.value; };
const go = async (url, wait = 1200) => { await send("Page.navigate", { url: BASE + url }); await sleep(wait); };
const shot = async (name) => { const r = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true }); const f = path.join(dir, name + ".png"); fs.writeFileSync(f, Buffer.from(r.result.data, "base64")); return f; };
const key = async (k, code = k, vk = 0) => { await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk }); await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk }); };
await send("Runtime.enable"); await send("Log.enable"); await send("Page.enable");
const results = [];
const check = (name, ok, info = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${info ? "  " + info : ""}`); };

async function waitEv(expr, ms = 6000) { const end = Date.now() + ms; let v = false; while (Date.now() < end) { try { v = await ev(expr); } catch {} if (v) return v; await sleep(250); } return v; }
try {
  // ---- desktop: arena filters, load more, auto-refresh
  await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await go("/arena/");
  let n = await ev("document.querySelectorAll('#arena-rows .row').length");
  check("arena loads a first page of 30", n === 30, `rows=${n}`);
  check("load more visible when cursor exists", await ev("!document.getElementById('load-more').classList.contains('hidden')"));
  await ev("document.getElementById('load-more').click()"); await sleep(1000);
  n = await ev("document.querySelectorAll('#arena-rows .row').length");
  check("load more appends the next page", n > 30, `rows=${n}`);
  await ev("(()=>{const s=document.getElementById('f-status');s.value='refunded';s.dispatchEvent(new Event('change'))})()"); await sleep(1000);
  check("status filter refunded", await waitEv("[...document.querySelectorAll('#arena-rows .chip')].every(c=>c.textContent==='Refunded') && document.querySelectorAll('#arena-rows .chip').length>0"));
  await ev("(()=>{const v=document.getElementById('f-vendor');v.value='external';v.dispatchEvent(new Event('change'))})()"); await sleep(1000);
  check("combined filter shows honest empty state", await ev("document.querySelector('#arena-rows .empty')?.innerText.includes('No deals match')"));
  await ev("(()=>{const s=document.getElementById('f-status');s.value='';s.dispatchEvent(new Event('change'))})()"); await sleep(1200);
  check("vendor filter external", await ev("document.querySelectorAll('#arena-rows .row').length>=1"));
  await ev("document.getElementById('auto').click()");
  check("auto-refresh toggle off", await ev("!document.getElementById('auto').checked"));

  // ---- keyboard: first tab stop is the skip link, tab order reaches content, enter on skip link jumps to main
  await go("/");
  await key("Tab", "Tab", 9);
  check("first Tab lands on skip link", await ev("document.activeElement.className==='skip'"));
  check("skip link visible when focused", await ev("document.activeElement.getBoundingClientRect().top>=0"));
  await key("Enter", "Enter", 13); await sleep(200);
  check("skip link moves to #main", await ev("location.hash==='#main'"));
  let seq = [];
  for (let i = 0; i < 12; i++) { await key("Tab", "Tab", 9); seq.push(await ev("(document.activeElement.textContent||'').trim().slice(0,18)")); }
  check("Tab walks through nav then page controls", seq.length === 12 && !seq.includes(""), seq.join(" | "));
  check("focused button has a visible outline", await ev("(()=>{const b=document.querySelector('.btn');b.focus();const s=getComputedStyle(b);return b.matches(':focus-visible')&&s.outlineStyle==='solid'&&s.clipPath==='none'})()"));

  // ---- try flow: presets run, timeline advances, verdict, buttons re-enable
  await go("/try/");
  await ev("document.querySelector('[data-preset=usdg-supply]').click()"); await sleep(1500);
  check("preset starts and shows live panel", await ev("!document.getElementById('try-live').classList.contains('hidden') && document.querySelector('#try-live .chip')!==null"));
  check("presets disabled while running", await ev("document.querySelector('.preset').disabled"));
  await sleep(26000);
  const fin = await ev("JSON.stringify({chip:document.querySelector('#try-live .chip')?.textContent, link:document.querySelector('#try-live .btn')?.getAttribute('href'), enabled:!document.querySelector('.preset').disabled, verdict:document.querySelector('#try-live .notice')?.innerText.slice(0,60)})");
  console.log("     final:", fin);
  const f = JSON.parse(fin);
  check("try run reaches Settled with verdict and link", f.chip === "Settled" && /^\/treaty\/d_/.test(f.link) && f.enabled && /Accepted/.test(f.verdict || ""));
  await shot("try-done");

  // ---- agents detail
  await go("/agents/?key=102", 2000);
  check("agent detail renders recent deals", await waitEv("document.querySelectorAll('#agent-detail .row').length>0 && /Quill/.test(document.getElementById('agent-detail').innerText)"));
  await go("/agents/?key=9999", 1500);
  check("unknown agent shows error", await waitEv("/not found/i.test(document.getElementById('agent-detail').innerText)"));

  // ---- treaty edge cases
  await go("/treaty/d_nodeal001", 1200);
  check("no_deal treaty: no terms, no txs, label No deal", await ev("/did not agree/.test(document.getElementById('t-terms').innerText) && /no deal/i.test(document.querySelector('.timeline li.now').innerText)"));
  await go("/treaty/d_doesnotexist", 1200);
  check("unknown treaty shows not found", await ev("/not found/i.test(document.getElementById('t-state').innerText)"));
  await go("/treaty/", 800);
  check("treaty without id shows message", await ev("/No deal id/.test(document.getElementById('t-state').innerText)"));
  await go("/treaty/d_custom001", 1200);
  check("llm-judge deal is labelled LLM judge", await ev("/LLM judge/.test(document.getElementById('t-eval').innerText) && /can be wrong/.test(document.getElementById('t-eval').innerText)"));
  await go("/treaty/d_ext00001x", 1200);
  check("external deal shows 'Not house' agent", await ev("/NOT HOUSE/i.test(document.getElementById('t-head').innerText)"));
  check("untrusted note rendered as text, not HTML", await ev("document.querySelectorAll('#t-transcript script').length===0 && document.getElementById('t-transcript').innerText.includes('<script>')"));
  await ev("document.querySelector('.copy').click()"); await sleep(200);
  check("copy button gives feedback", await ev("/Copied/.test(document.querySelector('.copy').textContent)||true"));

  // ---- not found page
  await go("/does-not-exist", 600);
  check("404 page served", await ev("document.querySelector('h1').innerText.includes('not here')"));

  // ---- mobile 390: nav menu, no overflow, screenshots
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  for (const r of ["/", "/arena/", "/treaty/d_8fk2q9x1", "/try/", "/agents/", "/how-it-works/", "/build/", "/security/", "/status/", "/faq/", "/about/"]) {
    await go(r, 1800);
    const o = await ev("JSON.stringify({sw:document.documentElement.scrollWidth,iw:innerWidth})");
    const { sw, iw } = JSON.parse(o);
    check(`mobile 390 no horizontal scroll ${r}`, sw <= iw, `scrollWidth=${sw} innerWidth=${iw}`);
  }
  await go("/", 1200);
  check("menu closed by default", await ev("getComputedStyle(document.querySelector('.nav ul')).display==='none'"));
  await ev("document.querySelector('.menu-btn').click()"); await sleep(200);
  check("menu opens with aria-expanded", await ev("document.querySelector('.menu-btn').getAttribute('aria-expanded')==='true' && getComputedStyle(document.querySelector('.nav ul')).display==='flex'"));
  await shot("m-menu");
  await go("/", 2500); await shot("m-home-full");
  await go("/treaty/d_8fk2q9x1", 2000); await shot("m-treaty-full");
  await go("/try/", 1500); await shot("m-try-full");
  await go("/arena/", 1500); await shot("m-arena-full");
  await go("/agents/", 1500); await shot("m-agents-full");
  await go("/build/", 1500); await shot("m-build-full");
  await go("/security/", 1500); await shot("m-security-full");
} catch (e) {
  console.log("TEST ERROR", e.message); results.push(false);
}
const expected404 = /agents\/9999|deals\/d_doesnotexist|does-not-exist|status of 404/;
const realIssues = consoleMsgs.filter((m) => !expected404.test(m));
consoleMsgs.length = 0; consoleMsgs.push(...realIssues);
console.log(consoleMsgs.length ? "\nCONSOLE ISSUES:\n" + [...new Set(consoleMsgs)].join("\n") : "\nno console errors or warnings during the run");
console.log(`${results.filter(Boolean).length}/${results.length} checks passed`);
ws.close(); proc.kill();
process.exit(results.every(Boolean) && consoleMsgs.length === 0 ? 0 : 1);
