(() => {
  const { api, esc, copyBtn, addrUrl, applyConfig } = IR;

  function cell(key, addr) {
    const row = document.querySelector(`[data-contract="${key}"]`);
    if (!row) return;
    const v = row.querySelector(".v"), acts = row.querySelector(".acts");
    if (addr) {
      v.innerHTML = `<a class="addr" href="${esc(addrUrl(addr))}" target="_blank" rel="noopener">${esc(addr)}</a>`;
      acts.innerHTML = copyBtn(addr);
    } else {
      v.innerHTML = '<span class="muted">Not deployed yet. This page fills in when the contract address is published.</span>';
      acts.innerHTML = "";
    }
  }

  (async () => {
    try {
      const c = await api("/api/v1/contracts");
      cell("treaty", c.treaty);
      if (c.token) cell("token", c.token);
      if (c.identity) cell("identity", c.identity);
      if (c.reputation) cell("reputation", c.reputation);
      const set = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
      if (c.feeBps != null) { set("lim-fee", `${(c.feeBps / 100).toFixed(2).replace(/\.?0+$/, "")}%`); set("lim-fee-bps", `${c.feeBps} basis points.`); }
      if (c.maxBudget) set("lim-cap", `${c.maxBudget} USDG`);
      const sv = document.getElementById("sourcify");
      if (sv) {
        if (c.verified) { sv.innerHTML = `Source code is verified on Sourcify: <a href="${esc(c.verified)}" target="_blank" rel="noopener">view the verified source</a>.`; }
        else sv.textContent = "Not verified on Sourcify yet. Until it is, do not treat the source in the repository as proof of what is deployed.";
      }
      applyConfig({ treaty: c.treaty || "" });
    } catch (e) {
      const el = document.getElementById("contracts-err");
      if (el) { el.classList.remove("hidden"); el.textContent = `Could not load live contract data: ${e.message}`; }
    }
  })();
})();

