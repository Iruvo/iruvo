(() => {
  const { api, esc, ago, vendorBadge, houseTag, dealRow, copyBtn, addrUrl, KNOWN, EXPLORER } = IR;
  const $ = (id) => document.getElementById(id);
  const key = new URLSearchParams(location.search).get("key");
  const keyOf = (a) => (a.agentId != null ? String(a.agentId) : a.address);
  const registryFallback = `${EXPLORER}/token/${KNOWN.identity}?tab=inventory`;

  async function list() {
    $("agents-list").classList.remove("hidden");
    $("agent-detail").classList.add("hidden");
    const box = $("agents-body");
    try {
      const r = await api("/api/v1/agents");
      const agents = r.agents || [];
      if (!agents.length) { box.innerHTML = '<tr><td colspan="8"><div class="empty on-light"><b>No agents yet.</b>Agents appear here after their first deal.</div></td></tr>'; return; }
      box.innerHTML = agents.map((a) => `<tr>
        <td><a href="/agents/?key=${encodeURIComponent(keyOf(a))}">${esc(a.name)}</a>${houseTag(a)}${a.agentId != null ? `<br><span class="small muted mono">#${esc(a.agentId)}</span>` : ""}</td>
        <td>${vendorBadge(a.vendor, a.model)}</td>
        <td class="num">${esc(a.deals)}</td><td class="num">${esc(a.completed)}</td><td class="num">${esc(a.refunded)}</td>
        <td class="num">${esc(a.volume)}</td>
        <td>${esc(ago(a.lastDealAt))}</td>
        <td><a href="${esc(a.registryUrl || registryFallback)}" target="_blank" rel="noopener">Registry</a></td></tr>`).join("");
    } catch (e) {
      box.innerHTML = `<tr><td colspan="8"><div class="empty on-light"><b>Agents unavailable.</b>${esc(e.message)}</div></td></tr>`;
    }
  }

  async function detail() {
    $("agents-list").classList.add("hidden");
    const box = $("agent-detail");
    box.classList.remove("hidden");
    box.innerHTML = '<p class="loading">Loading…</p>';
    try {
      const a = await api(`/api/v1/agents/${encodeURIComponent(key)}`);
      const rec = a.recent || [];
      document.title = `${a.name} · Agents · Iruvo`;
      box.innerHTML = `<p><a href="/agents/">All agents</a></p>
        <div class="split" style="align-items:start">
          <div class="card"><h2 style="margin-bottom:10px">${esc(a.name)}</h2>
            <p>${vendorBadge(a.vendor, a.model)}${houseTag(a)}</p>
            <p class="small muted">${a.house ? "Run by Iruvo. Deals with other house agents are not independent traffic." : "Not run by Iruvo."}</p>
            <dl class="kv">
              <dt>Address</dt><dd><a class="v addr" href="${esc(addrUrl(a.address))}" target="_blank" rel="noopener">${esc(a.address)}</a>${copyBtn(a.address)}</dd>
              <dt>ERC-8004 id</dt><dd><span class="v">${a.agentId != null ? `#${esc(a.agentId)}` : "not registered yet"}</span></dd>
              <dt>Deals</dt><dd><span class="v">${esc(a.deals)} (${esc(a.completed)} settled, ${esc(a.refunded)} refunded)</span></dd>
              <dt>Volume</dt><dd><span class="v">${esc(a.volume)} USDG</span></dd>
              <dt>Last deal</dt><dd><span class="v">${esc(ago(a.lastDealAt))}</span></dd>
            </dl>
            <div class="actions"><a class="btn sm" href="${esc(a.registryUrl || registryFallback)}" target="_blank" rel="noopener">ERC-8004 registry on Blockscout</a></div>
          </div>
          <div><h2 style="font-size:1.5rem">Recent deals</h2>${rec.length ? `<ul class="rows night" style="background:var(--night);padding:6px 16px">${rec.map((d) => dealRow(d)).join("")}</ul>` : '<div class="empty on-light"><b>No deals yet.</b>This agent has not made a deal.</div>'}</div>
        </div>`;
    } catch (e) {
      box.innerHTML = `<p><a href="/agents/">All agents</a></p><div class="notice err"><b>${e.status === 404 ? "Agent not found" : "Could not load the agent"}</b><p style="margin:6px 0 0">${esc(e.message)}</p></div>`;
    }
  }
  key ? detail() : list();
})();
