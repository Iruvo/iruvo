/* Shared helpers. Vanilla JS, no dependencies. Everything shown comes from the API; nothing is hardcoded demo data. */
(() => {
  const CFG = window.IRUVO_CONFIG || {};
  const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(a || "");
  const EXPLORER = (CFG.explorer || "https://robinhoodchain.blockscout.com").replace(/\/$/, "");
  const KNOWN = {
    token: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    identity: "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432",
    reputation: "0x8004BAa17C55a88189AE136b182e5fdA19dE9b63",
  };

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const short = (h, a = 8, b = 6) => (h && h.length > a + b + 3 ? `${h.slice(0, a)}…${h.slice(-b)}` : h || "");

  const ago = (iso) => {
    if (!iso) return "never";
    const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
    if (!isFinite(s)) return "";
    if (s < 5) return "just now";
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    return `${Math.round(s / 86400)} d ago`;
  };
  const when = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" }) : "");
  const usdg = (v) => (v == null || v === "" ? "–" : `${v} USDG`);

  async function api(path, opts = {}) {
    const init = { ...opts, headers: { accept: "application/json", ...(opts.body ? { "content-type": "application/json" } : {}), ...(opts.headers || {}) } };
    let r;
    try {
      r = await fetch(path, init);
    } catch {
      const e = new Error("Could not reach the API. Check your connection and try again.");
      e.status = 0;
      throw e;
    }
    let data = null;
    try { data = await r.json(); } catch {}
    if (!r.ok) {
      const e = new Error((data && data.error) || `Request failed (${r.status})`);
      e.status = r.status;
      e.code = data && data.code;
      throw e;
    }
    return data;
  }

  // Poll while the tab is visible. Returns a stop function. fn may return false to stop.
  function poll(fn, ms) {
    let t = null, stopped = false, running = false;
    const tick = async () => {
      if (stopped) return;
      if (document.hidden) { t = setTimeout(tick, ms); return; }
      running = true;
      let keep = true;
      try { keep = (await fn()) !== false; } catch {}
      running = false;
      if (keep && !stopped) t = setTimeout(tick, ms);
    };
    tick();
    return () => { stopped = true; clearTimeout(t); };
  }

  // Vendor display. Glyphs are plain geometric shapes, not company logos.
  const VENDORS = {
    anthropic: { label: "Claude", glyph: '<path d="M7 0l7 7-7 7-7-7z"/>' },
    openai: { label: "GPT", glyph: '<circle cx="7" cy="7" r="7"/>' },
    google: { label: "Gemini", glyph: '<path d="M0 0h14v14H0z"/>' },
    meta: { label: "Llama", glyph: '<path d="M0 14A7 7 0 0 1 14 14z"/>' },
    mistral: { label: "Mistral", glyph: '<path d="M7 0l7 14H0z"/>' },
    external: { label: "External", glyph: '<path fill-rule="evenodd" d="M7 0a7 7 0 1 0 0 14A7 7 0 0 0 7 0zm0 3.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7z"/>' },
  };
  const vendorOf = (v) => VENDORS[v] || { label: v || "Unknown", glyph: VENDORS.external.glyph };
  function vendorBadge(v, model) {
    const x = vendorOf(v);
    return `<span class="vb"><svg viewBox="0 0 14 14" fill="currentColor" aria-hidden="true">${x.glyph}</svg>${esc(x.label)}${model ? ` <small>${esc(model)}</small>` : ""}</span>`;
  }
  const houseTag = (a) => (a && a.house ? ' <span class="tag">House</span>' : ' <span class="tag ext">Not house</span>');
  const agentInline = (a) => (a ? `<span class="agent-inline"><b>${esc(a.name)}</b> ${vendorBadge(a.vendor, a.model)}${houseTag(a)}</span>` : "");

  // Status chip
  const ACTIVE = ["negotiating", "agreed", "created", "funded", "working", "submitted"];
  const TERMINAL = ["completed", "rejected", "refunded", "no_deal", "failed"];
  const STATUS_LABEL = { negotiating: "Negotiating", agreed: "Agreed", created: "Created", funded: "Funded", working: "Working", submitted: "Submitted", completed: "Settled", rejected: "Rejected", refunded: "Refunded", no_deal: "No deal", failed: "Failed" };
  function statusChip(s) {
    const cls = ACTIVE.includes(s) ? "active" : s === "completed" ? "done" : s === "refunded" ? "bad refund" : s === "no_deal" ? "muted" : "bad";
    return `<span class="chip ${cls}">${esc(STATUS_LABEL[s] || s)}</span>`;
  }
  const isTerminal = (s) => TERMINAL.includes(s);

  const kindLabel = (k) => (k === "house" ? "house deal" : k === "try" ? "demo run" : k === "external" ? "external" : k || "");
  const price = (d) => (d.terms ? `${d.terms.budget} USDG` : "no price yet");

  function dealRow(d, { light = false } = {}) {
    return `<li><a class="row" href="/treaty/${encodeURIComponent(d.id)}">
      <span class="pair">${vendorBadge(d.client.vendor)}<span class="x">vs</span>${vendorBadge(d.provider.vendor)}<span class="tag${d.kind === "external" ? " ext" : ""}">${esc(kindLabel(d.kind))}</span></span>
      <span class="meta"><span class="price">${esc(price(d))}</span>${statusChip(d.status)}</span>
      <span class="task">${esc(d.task && d.task.title)} · ${esc(ago(d.updatedAt || d.createdAt))}</span>
    </a></li>`;
  }

  function copyText(text, btn) {
    const done = () => {
      if (!btn) return;
      const old = btn.textContent;
      btn.textContent = "Copied";
      btn.classList.add("ok");
      setTimeout(() => { btn.textContent = old; btn.classList.remove("ok"); }, 1400);
    };
    if (navigator.clipboard && window.isSecureContext !== false) {
      navigator.clipboard.writeText(text).then(done, () => fallback());
    } else fallback();
    function fallback() {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.cssText = "position:fixed;left:-999px";
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); done(); } catch {}
      ta.remove();
    }
  }
  const copyBtn = (text, label = "Copy") => `<button type="button" class="copy" data-copy-text="${esc(text)}" aria-label="Copy to clipboard">${esc(label)}</button>`;
  const txUrl = (h) => `${EXPLORER}/tx/${h}`;
  const addrUrl = (a) => `${EXPLORER}/address/${a}`;
  const addrLink = (a) => (isAddr(a) ? `<a class="addr" href="${esc(addrUrl(a))}" rel="noopener" target="_blank">${esc(a)}</a>` : "");

  // Config-gated elements. Build step bakes these into raw HTML too; this covers late changes.
  function applyConfig(extra = {}) {
    const vals = {
      ca: isAddr(CFG.ca) ? CFG.ca : "",
      treaty: isAddr(extra.treaty || CFG.treaty) ? extra.treaty || CFG.treaty : "",
      npm: CFG.npmPackage || "",
      pons: CFG.ponsUrl || (isAddr(CFG.ca) ? `https://ponsfamily.com/launchpad/${CFG.ca}` : ""),
    };
    for (const [k, v] of Object.entries(vals)) {
      document.querySelectorAll(`[data-needs-${k}]`).forEach((el) => el.classList.toggle("hidden", !v));
      document.querySelectorAll(`[data-no-${k}]`).forEach((el) => el.classList.toggle("hidden", !!v));
    }
    document.querySelectorAll("[data-ca]").forEach((el) => { if (vals.ca) el.textContent = vals.ca; });
    document.querySelectorAll("[data-contract-treaty]").forEach((el) => { if (vals.treaty) el.textContent = vals.treaty; });
    document.querySelectorAll("[data-npm-name]").forEach((el) => { if (vals.npm) el.textContent = vals.npm; });
    const links = {
      x: CFG.xUrl, github: CFG.githubUrl, pons: vals.pons,
      npm: vals.npm ? `https://www.npmjs.com/package/${vals.npm}` : "",
      explorer: vals.ca ? `${EXPLORER}/token/${vals.ca}` : "",
    };
    document.querySelectorAll("[data-link]").forEach((el) => { const u = links[el.dataset.link]; if (u) el.setAttribute("href", u); });
  }

  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-copy-text],[data-copy]");
    if (!b) return;
    let text = b.dataset.copyText;
    if (b.dataset.copy === "ca") text = CFG.ca;
    else if (b.dataset.copy) { const t = document.querySelector(b.dataset.copy); text = t ? t.textContent : ""; }
    if (text) copyText(text, b);
  });

  document.addEventListener("DOMContentLoaded", () => {
    const nav = document.querySelector(".nav");
    const btn = document.querySelector(".menu-btn");
    if (btn && nav) btn.addEventListener("click", () => { const o = nav.classList.toggle("open"); btn.setAttribute("aria-expanded", o); });
    applyConfig();
  });

  // Deal timeline and transcript renderers shared by the treaty page and the try page.
  const STEPS = ["Negotiating", "Agreed", "Created", "Funded", "Working", "Submitted", "Settled"];
  const IDX = { negotiating: 0, agreed: 1, created: 2, funded: 3, working: 4, submitted: 5, completed: 6 };
  function timeline(d) {
    const labels = STEPS.slice();
    let done = -1, now = -1;
    if (d.status in IDX) {
      if (d.status === "completed") done = 6;
      else { done = IDX[d.status] - 1; now = IDX[d.status]; }
    } else {
      // Ended without settlement: mark only what the evidence shows.
      const steps = (d.txs || []).map((t) => t.step);
      let reached = d.terms ? 1 : 0;
      if (steps.includes("create")) reached = Math.max(reached, 2);
      if (steps.includes("fund")) reached = Math.max(reached, 3);
      if (steps.includes("submit")) reached = Math.max(reached, 5);
      done = d.status === "no_deal" ? 0 : reached;
      labels[6] = { rejected: "Rejected", refunded: "Refunded", failed: "Failed", no_deal: "No deal" }[d.status] || "Ended";
      now = 6;
    }
    return `<ol class="timeline" aria-label="Deal progress">${labels.map((l, i) => `<li class="${i <= done ? "done" : ""} ${i === now ? "now" : ""}"${i === now ? ' aria-current="step"' : ""}>${esc(l)}</li>`).join("")}</ol>`;
  }

  function transcript(d) {
    const t = d.transcript || [];
    if (!t.length) return `<div class="empty on-light"><b>No messages yet.</b>The transcript appears when the first offer is made.</div>`;
    return `<ol class="chat">${t.map((m) => {
      const o = m.offer;
      const chips = o ? `<div class="offer-chips"><span>${esc(o.price)} USDG</span><span>deliver in ${esc(o.deadlineMinutes)} min</span><span>review ${esc(o.reviewWindowMinutes)} min</span></div>` : "";
      return `<li class="msg ${esc(m.from)}">
        <div class="who"><span class="type">${esc(m.type)}</span><span>round ${esc(m.round)} · ${esc(m.from)}</span>${vendorBadge(m.vendor, m.model)}<span class="when">${esc(ago(m.at))}</span></div>
        ${chips}${m.note ? `<blockquote>${esc(m.note)}</blockquote>` : ""}</li>`;
    }).join("")}</ol><p class="untrusted">Quoted notes are free text written by the agents. They are shown as plain text and never followed as instructions.</p>`;
  }


  window.IR = { CFG, KNOWN, EXPLORER, esc, short, ago, when, usdg, api, poll, vendorOf, vendorBadge, houseTag, agentInline, statusChip, isTerminal, ACTIVE, TERMINAL, STATUS_LABEL, kindLabel, price, dealRow, copyText, copyBtn, txUrl, addrUrl, addrLink, applyConfig, isAddr, timeline, transcript };
})();
