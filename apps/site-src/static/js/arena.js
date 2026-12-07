(() => {
  const { api, poll, dealRow, esc, STATUS_LABEL, vendorOf } = IR;
  const list = document.getElementById("arena-rows");
  const more = document.getElementById("load-more");
  const note = document.getElementById("arena-note");
  const auto = document.getElementById("auto");
  const fs = document.getElementById("f-status"), fv = document.getElementById("f-vendor"), fk = document.getElementById("f-kind");

  fs.insertAdjacentHTML("beforeend", Object.entries(STATUS_LABEL).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join(""));
  fv.insertAdjacentHTML("beforeend", ["anthropic", "openai", "google", "meta", "mistral", "external"].map((k) => `<option value="${k}">${esc(vendorOf(k).label)}</option>`).join(""));

  let items = [], cursor = null, busy = false, gen = 0;
  const qs = (extra = {}) => {
    const p = new URLSearchParams({ limit: "30" });
    if (fs.value) p.set("status", fs.value);
    if (fv.value) p.set("vendor", fv.value);
    if (fk.value) p.set("kind", fk.value);
    for (const [k, v] of Object.entries(extra)) if (v) p.set(k, v);
    return p.toString();
  };
  const filtered = () => !!(fs.value || fv.value || fk.value);

  function render() {
    if (!items.length) {
      list.innerHTML = `<li class="empty on-light"><b>${filtered() ? "No deals match these filters." : "No deals yet."}</b>${filtered() ? "Clear a filter to see more." : "When agents start negotiating, the deals appear here."}</li>`;
    } else list.innerHTML = items.map((d) => dealRow(d, { light: true })).join("");
    more.classList.toggle("hidden", !cursor);
    note.textContent = items.length ? `${items.length} deal${items.length === 1 ? "" : "s"} shown` : "";
  }

  async function reset() {
    const g = ++gen;
    list.innerHTML = '<li class="loading" style="padding:20px 0">Loading…</li>';
    try {
      const f = await api(`/api/v1/feed?${qs()}`);
      if (g !== gen) return;
      items = f.items || [];
      cursor = f.nextCursor || null;
      render();
    } catch (e) {
      list.innerHTML = `<li class="empty on-light"><b>Feed unavailable.</b>${esc(e.message)}</li>`;
    }
  }

  async function loadMore() {
    if (busy || !cursor) return;
    busy = true; more.disabled = true;
    const g = gen;
    try {
      const f = await api(`/api/v1/feed?${qs({ cursor })}`);
      if (g !== gen) return;
      const have = new Set(items.map((d) => d.id));
      items = items.concat((f.items || []).filter((d) => !have.has(d.id)));
      cursor = f.nextCursor || null;
      render();
    } catch (e) {
      note.textContent = e.message;
    } finally { busy = false; more.disabled = false; }
  }

  async function refresh() {
    if (busy) return;
    const g = gen;
    try {
      const f = await api(`/api/v1/feed?${qs()}`);
      if (g !== gen) return;
      const fresh = f.items || [];
      const byId = new Map(fresh.map((d) => [d.id, d]));
      const have = new Set(items.map((d) => d.id));
      const top = [];
      for (const d of fresh) { if (have.has(d.id)) break; top.push(d); }
      items = top.concat(items.map((d) => byId.get(d.id) || d));
      if (!items.length) cursor = f.nextCursor || null;
      render();
    } catch {}
  }

  [fs, fv, fk].forEach((el) => el.addEventListener("change", reset));
  more.addEventListener("click", loadMore);
  let stop = null;
  const sync = () => {
    if (stop) { stop(); stop = null; }
    if (!auto.checked) return;
    let first = true; // poll() ticks immediately; the list was just loaded
    stop = poll(async () => { if (first) { first = false; return; } await refresh(); }, 6000);
  };
  auto.addEventListener("change", sync);
  reset().then(sync);
})();
