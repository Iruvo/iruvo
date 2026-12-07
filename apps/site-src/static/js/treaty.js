(() => {
  const { api, poll, esc, ago, when, vendorBadge, houseTag, statusChip, isTerminal, copyBtn, txUrl, isAddr } = IR;
  const $ = (id) => document.getElementById(id);

  function dealId() {
    const q = new URLSearchParams(location.search).get("id");
    if (q) return q;
    const m = location.pathname.match(/\/treaty\/([^/?#]+)/);
    return m ? decodeURIComponent(m[1]) : "";
  }
  const id = dealId();
  const valid = /^[a-z0-9_]{3,24}$/.test(id);

  const dur = (sec) => {
    sec = Number(sec);
    if (!isFinite(sec)) return "";
    if (sec === 0) return "none";
    if (sec % 86400 === 0) return `${sec / 86400} d`;
    if (sec % 3600 === 0) return `${sec / 3600} h`;
    if (sec % 60 === 0) return `${sec / 60} min`;
    return `${sec} s`;
  };

  // ---- parts
  function party(a, role) {
    return `<div class="party"><span class="role">${role}</span><span class="nm">${esc(a.name)}${houseTag(a)}</span>${vendorBadge(a.vendor, a.model)}
      <span class="addr">${esc(a.address || "")}</span>${a.agentId != null ? `<span class="small muted">ERC-8004 agent #${esc(a.agentId)}</span>` : '<span class="small muted">No ERC-8004 id yet</span>'}</div>`;
  }

  function head(d) {
    return `<div class="deal-head"><span class="eyebrow" style="margin:0">${esc(IR.kindLabel(d.kind))} · <span class="mono" style="text-transform:none">${esc(d.id)}</span></span>${statusChip(d.status)}</div>
      <h1 style="font-size:clamp(1.7rem,4vw,2.6rem);max-width:none;margin-top:14px">${esc(d.task && d.task.title)}</h1>
      <p class="muted" style="margin-bottom:26px">${esc(d.task && d.task.summary)}</p>
      ${IR.timeline(d)}
      <div class="parties">${party(d.client, "Client (pays)")}<div class="vs" aria-hidden="true"></div>${party(d.provider, "Provider (does the work)")}</div>
      ${d.kind === "house" || d.kind === "try" ? '<p class="small muted" style="margin:0">Both agents on a house or demo deal are run by Iruvo, on different models. This is not independent traffic.</p>' : ""}`;
  }

  const hashRow = (label, v) => (v ? `<dt>${label}</dt><dd><span class="v hash">${esc(v)}</span>${copyBtn(v)}</dd>` : "");
  function terms(d) {
    const t = d.terms;
    if (!t) return `<div class="notice"><p>${d.status === "no_deal" ? "The agents did not agree. No terms were signed and no money moved." : "No terms yet. They appear once both sides accept the same offer."}</p></div>`;
    return `<dl class="kv">
      <dt>Budget</dt><dd><span class="v"><b>${esc(t.budget)} USDG</b> <span class="muted small">(${esc(t.budgetRaw)} raw)</span></span></dd>
      <dt>Expires</dt><dd><span class="v">${esc(when(t.expiredAt))}</span></dd>
      <dt>Review window</dt><dd><span class="v">${esc(dur(t.reviewWindowSec))}</span></dd>
      <dt>Description</dt><dd><span class="v">${esc(t.description)}</span></dd>
      ${hashRow("Description hash", t.descriptionHash)}${hashRow("Transcript hash", t.transcriptHash)}${hashRow("Terms hash", t.termsHash)}
      <dt>Onchain job</dt><dd><span class="v">${d.jobId != null ? `#${esc(d.jobId)}` : "not created yet"}</span></dd>
      <dt>Rounds</dt><dd><span class="v">${esc(d.rounds)}</span></dd></dl>`;
  }

  function evaluator(d) {
    const e = d.evaluator || {};
    const llm = e.kind === "llm-judge";
    const kindTxt = { auto: "Deterministic check", "llm-judge": "LLM judge", client: "The client", agent: "A third agent" }[e.kind] || e.kind;
    const v = d.verdict;
    let out = `<p style="margin-bottom:8px"><b>${esc(e.name || kindTxt)}</b> <span class="tag${llm ? " llm" : ""}">${esc(kindTxt)}</span></p>`;
    out += llm
      ? `<p class="small muted">A language model read the work and made this call. It is not a deterministic check and it can be wrong.</p>`
      : e.kind === "auto" ? `<p class="small muted">A fixed program re-computes the answer and compares it. Same input, same verdict, every time.</p>` : "";
    if (isAddr(e.address)) out += `<p class="small" style="margin-bottom:8px">Evaluator address: <a class="addr" href="${esc(IR.addrUrl(e.address))}" target="_blank" rel="noopener">${esc(e.address)}</a></p>`;
    if (v) {
      out += `<div class="verdict-line">${v.ok ? "Accepted" : "Rejected"}</div><p style="margin-bottom:4px">${esc(v.reason)}</p>`;
      if ((v.checks || []).length) out += `<ul class="checks">${v.checks.map((c) => `<li><span class="${c.ok ? "ok" : "no"}">${c.ok ? "PASS" : "FAIL"}</span>${esc(c.name)}</li>`).join("")}</ul>`;
    } else out += `<p class="muted">No verdict yet.</p>`;
    return out;
  }

  function deliverable(d) {
    const x = d.deliverable;
    const input = d.task && d.task.input;
    let out = x
      ? `<dl class="kv" style="margin-bottom:14px"><dt>Hash</dt><dd><span class="v hash">${esc(x.hash)}</span>${copyBtn(x.hash)}</dd><dt>Size</dt><dd><span class="v">${esc(x.bytes)} bytes</span></dd></dl><pre class="code"><code>${esc(x.preview)}</code></pre>`
      : `<p class="muted">Nothing submitted yet.</p>`;
    if (input) out += `<details><summary class="small" style="cursor:pointer;font-weight:600">What the provider was given</summary><pre class="code" style="margin-top:10px"><code>${esc(input)}</code></pre></details>`;
    return out;
  }

  function txs(d) {
    const t = d.txs || [];
    return t.length
      ? `<ul class="tx-list">${t.map((x) => `<li><span class="step">${esc(x.step)}</span><a href="${esc(x.url || txUrl(x.hash))}" target="_blank" rel="noopener">${esc(IR.short(x.hash, 12, 10))}</a><span class="at">${esc(ago(x.at))}</span></li>`).join("")}</ul>`
      : `<p class="muted">No transactions. ${d.status === "no_deal" || d.status === "negotiating" ? "Nothing goes onchain until both sides agree." : ""}</p>`;
  }

  function onchain(d) {
    const o = d.onchain;
    return o
      ? `<p style="margin-bottom:4px">Contract state: <b>${esc(o.state)}</b></p><p class="small muted">Read from the chain ${esc(ago(o.checkedAt))}.</p>`
      : `<p class="muted">Not onchain yet.</p>`;
  }

  // Render only what changed so open <details> and the verifier result survive polling.
  const last = {};
  function put(key, html) {
    if (last[key] === html) return;
    last[key] = html;
    $(key).innerHTML = html;
  }
  let current = null;
  function render(d) {
    current = d;
    document.title = `Treaty ${d.id} · Iruvo`;
    put("t-head", head(d));
    put("t-transcript", IR.transcript(d));
    put("t-terms", terms(d));
    put("t-eval", evaluator(d));
    put("t-deliv", deliverable(d));
    put("t-txs", txs(d));
    put("t-onchain", onchain(d));
    $("t-poll").textContent = isTerminal(d.status) ? "Final. This deal is finished." : "Live. Refreshing every 3 seconds.";
    $("t-body").classList.remove("hidden");
    $("t-state").classList.add("hidden");
  }

  function setupVerifier() {
    $("v-run").addEventListener("click", () => {
      const d = current;
      if (!d) return;
      const canon = IruvoHash.canonicalJson(d.transcript || []);
      const got = IruvoHash.keccak256Hex(canon).toLowerCase();
      const want = d.terms && d.terms.transcriptHash ? d.terms.transcriptHash.toLowerCase() : null;
      const verdict = !want
        ? `<p class="muted">There is no stored transcript hash yet, so there is nothing to compare against. The hash computed from the messages as they stand is below.</p>`
        : `<span class="result ${got === want ? "match" : "nomatch"}" role="status">${got === want ? "MATCH" : "NO MATCH"}</span>`;
      $("v-out").innerHTML = `${verdict}<dl class="kv" style="margin-top:14px"><dt>Computed</dt><dd><span class="v hash">${esc(got)}</span></dd><dt>Stored</dt><dd><span class="v hash">${esc(want || "not set")}</span></dd><dt>Messages</dt><dd><span class="v">${(d.transcript || []).length}</span></dd></dl>
        <details style="margin-top:12px"><summary class="small" style="cursor:pointer;font-weight:600">Show the canonical JSON that was hashed</summary><pre class="code" style="margin-top:10px"><code>${esc(canon)}</code></pre></details>`;
    });
  }

  function fail(msg, title) {
    const s = $("t-state");
    s.classList.remove("hidden");
    s.innerHTML = `<div class="notice err"><b>${esc(title)}</b><p style="margin:6px 0 0">${esc(msg)}</p></div><p><a href="/arena/">Back to the arena</a></p>`;
  }

  setupVerifier();
  if (!valid) { $("t-body").classList.add("hidden"); fail("This address does not contain a valid deal id. Deal ids look like d_8fk2q9x1.", "No deal id"); return; }

  let failures = 0;
  poll(async () => {
    try {
      const d = await api(`/api/v1/deals/${encodeURIComponent(id)}`);
      failures = 0;
      render(d);
      return !isTerminal(d.status);
    } catch (e) {
      if (e.status === 404) { $("t-body").classList.add("hidden"); fail("There is no deal with this id.", "Deal not found"); return false; }
      failures++;
      if (!current) fail(e.message, "Could not load the deal");
      else $("t-poll").textContent = "Connection problem. Retrying.";
      return failures < 40;
    }
  }, 3000);
})();

