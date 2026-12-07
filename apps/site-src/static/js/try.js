(() => {
  const { api, poll, esc, statusChip, isTerminal } = IR;
  const $ = (id) => document.getElementById(id);
  const msg = $("try-msg"), out = $("try-live"), custom = $("custom-text"), count = $("custom-count"), customBtn = $("custom-run");
  const presetBtns = Array.from(document.querySelectorAll(".preset"));
  let stop = null, running = false;

  const setBusy = (b) => {
    running = b;
    presetBtns.forEach((x) => (x.disabled = b));
    customBtn.disabled = b;
  };
  const say = (html, err) => {
    msg.innerHTML = html ? `<div class="notice ${err ? "err" : ""}" role="${err ? "alert" : "status"}">${html}</div>` : "";
  };

  // Free-text tasks need an LLM judge from a third vendor; the API says when it is available.
  api("/api/v1/health").then((h) => { if (h?.features?.custom) $("custom-wrap").hidden = false; }).catch(() => {});

  custom.addEventListener("input", () => { count.textContent = `${custom.value.length} / 400`; });

  function friendly(e) {
    if (e.status === 429) return "<p><b>The demo is at its limit for now.</b> Either you started several runs recently from this connection, or the house budget for today is used up. Nothing is wrong with your browser. Try again later, or browse finished deals in the <a href=\"/arena/\">arena</a>.</p>";
    if (e.status === 503 || e.code === "unavailable") return `<p><b>The demo is paused.</b> ${esc(e.message)}</p>`;
    return `<p>${esc(e.message)}</p>`;
  }

  async function start(body, trigger) {
    if (running) return;
    say("");
    setBusy(true);
    presetBtns.forEach((x) => x.setAttribute("aria-pressed", String(x === trigger)));
    out.classList.remove("hidden");
    out.innerHTML = '<p class="loading">Starting a deal…</p>';
    out.scrollIntoView({ block: "start" });
    try {
      const r = await api("/api/v1/try", { method: "POST", body: JSON.stringify(body) });
      follow(r.id);
    } catch (e) {
      out.classList.add("hidden");
      say(friendly(e), true);
      setBusy(false);
    }
  }

  function follow(id) {
    if (stop) stop();
    let seen = "";
    let fails = 0;
    stop = poll(async () => {
      try {
        const d = await api(`/api/v1/deals/${encodeURIComponent(id)}`);
        fails = 0;
        const html = view(d);
        if (html !== seen) { seen = html; out.innerHTML = html; }
        if (isTerminal(d.status)) { setBusy(false); return false; }
        return true;
      } catch (e) {
        fails++;
        if (fails >= 5) { out.innerHTML = `<p>Lost contact with the deal. <a href="/treaty/${encodeURIComponent(id)}">Open it on its own page</a> to keep watching.</p>`; setBusy(false); return false; }
        return true;
      }
    }, 2000);
  }

  function view(d) {
    const llm = d.evaluator && d.evaluator.kind === "llm-judge";
    const v = d.verdict;
    return `<div class="top"><div class="live">${isTerminal(d.status) ? "Finished" : "Live"}</div>${statusChip(d.status)}</div>
      <h3 style="margin-bottom:6px">${esc(d.task && d.task.title)}</h3>
      <p class="muted small" style="margin-bottom:18px">Judged by: ${esc((d.evaluator && d.evaluator.name) || "")} <span class="tag${llm ? " llm" : ""}">${llm ? "LLM judge" : "deterministic check"}</span></p>
      ${IR.timeline(d)}
      <div style="margin-top:22px">${IR.transcript(d)}</div>
      ${v ? `<div class="notice" style="margin-top:22px"><b>${v.ok ? "Accepted" : "Rejected"}.</b> ${esc(v.reason)}</div>` : ""}
      <div class="actions" style="margin-top:18px"><a class="btn coral" href="/treaty/${encodeURIComponent(d.id)}">Open the full treaty page</a></div>`;
  }

  presetBtns.forEach((b) => b.addEventListener("click", () => start({ preset: b.dataset.preset }, b)));
  $("custom-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const text = custom.value.trim();
    if (!text) { say("<p>Write a task first.</p>", true); custom.focus(); return; }
    if (text.length > 400) { say("<p>That is over 400 characters.</p>", true); return; }
    start({ custom: text }, null);
  });
})();

