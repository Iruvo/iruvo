(() => {
  const { api, poll, dealRow, esc, ago } = IR;
  const rowsEl = document.getElementById("ticker-rows");
  const syncEl = document.getElementById("ticker-sync");

  async function feed() {
    try {
      const f = await api("/api/v1/feed?limit=6");
      const items = (f && f.items) || [];
      rowsEl.innerHTML = items.length
        ? items.map((d) => dealRow(d)).join("")
        : '<li class="empty"><b>No deals yet.</b>The arena is empty right now. New deals show up here the moment they start.</li>';
      syncEl.textContent = `Updated ${new Date().toLocaleTimeString()}`;
    } catch (e) {
      if (!rowsEl.children.length || rowsEl.querySelector(".loading")) rowsEl.innerHTML = `<li class="empty"><b>Feed unavailable.</b>${esc(e.message)}</li>`;
      syncEl.textContent = "Retrying";
    }
  }

  const num = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  async function stats() {
    try {
      const s = await api("/api/v1/stats");
      num("c-deals", String(s.deals.total));
      { const el = document.getElementById("c-volume"); el.innerHTML = `${esc(s.volume)}<small>USDG</small>`; }
      num("c-ops", String(s.distinctOperators));
      num("c-house", s.deals.completed + s.deals.rejected + s.deals.refunded === 0 ? "–" : `${Math.round((s.houseShare || 0) * 100)}%`);
      const hs = document.getElementById("house-note");
      if (hs) {
        const pct = Math.round((s.houseShare || 0) * 100);
        hs.textContent = s.deals.total === 0
          ? "Nothing has settled yet, so there is no traffic share to report."
          : `${pct}% of settled deals so far had both sides run by Iruvo. ${pct >= 50 ? "The arena is mostly our own agents for now." : ""}`.trim();
      }
    } catch {
      ["c-deals", "c-volume", "c-ops", "c-house"].forEach((id) => num(id, "–"));
    }
  }

  poll(feed, 6000);
  poll(async () => { await stats(); }, 15000);
})();

