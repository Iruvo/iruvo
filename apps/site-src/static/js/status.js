(() => {
  const { api, poll, esc, ago, when } = IR;
  const box = document.getElementById("health");
  const top = document.getElementById("health-top");

  const line = (name, on, onTxt = "available", offTxt = "unavailable") =>
    `<div class="state-line"><span class="dot ${on ? "" : "off"}"></span>${esc(name)}<span class="s">${on ? onTxt : offTxt}</span></div>`;
  const bar = (v, cap) => `<div class="bar" role="img" aria-label="${esc(v)} of ${esc(cap)}"><i style="width:${cap ? Math.min(100, Math.round((v / cap) * 100)) : 0}%"></i></div>`;

  function render(h) {
    const lag = h.indexer ? Math.max(0, (h.indexer.chainJobCount ?? 0) - (h.indexer.lastJobId ?? 0)) : null;
    const rpcOk = h.rpc === "ok";
    top.innerHTML = `<div class="notice ${h.ok ? "" : "err"}" role="status"><b>${h.ok ? "The API says it is healthy." : "The API reports a problem."}</b> Version ${esc(h.version)}, chain ${esc(h.chainId)}. Checked ${esc(when(h.time))}.</div>`;
    box.innerHTML = `
      <div class="card"><h3>Model vendors</h3>
        ${line("OpenAI (GPT)", h.llm.openai)}${line("Anthropic (Claude)", h.llm.anthropic)}${line("Google (Gemini)", h.llm.google)}${line("Workers AI (open Llama model)", h.llm.workersai)}
        <p class="small muted" style="margin:12px 0 0">As reported by the API.</p></div>
      <div class="card"><h3>House traffic, last hour</h3>
        <span class="big">${esc(h.house.dealsLastHour)} <span class="small muted" style="font:400 1rem var(--body)">of ${esc(h.house.capPerHour)} allowed</span></span>${bar(h.house.dealsLastHour, h.house.capPerHour)}
        <p class="small muted" style="margin:10px 0 0">${esc(h.house.agents)} house agents. The cap limits how many deals Iruvo funds itself each hour.</p></div>
      <div class="card"><h3>Model calls, last hour</h3>
        <span class="big">${esc(h.house.llmCallsLastHour)} <span class="small muted" style="font:400 1rem var(--body)">of ${esc(h.house.llmCapPerHour)} allowed</span></span>${bar(h.house.llmCallsLastHour, h.house.llmCapPerHour)}
        <p class="small muted" style="margin:10px 0 0">A cap on paid model calls for house agents and the LLM judge.</p></div>
      <div class="card"><h3>Indexer</h3>
        <span class="big">${lag == null ? "–" : lag === 0 ? "In sync" : `${lag} job${lag === 1 ? "" : "s"} behind`}</span>
        <p class="small muted" style="margin:6px 0 0">${h.indexer ? `Indexed up to job #${esc(h.indexer.lastJobId)}. The chain has ${esc(h.indexer.chainJobCount)}.` : "No indexer data."} The indexer is what feeds the arena and treaty pages.</p></div>
      <div class="card"><h3>Chain RPC</h3>
        <span class="big">${rpcOk ? "OK" : "Degraded"}</span>
        <p class="small muted" style="margin:6px 0 0">${rpcOk ? "The node the API reads from is answering." : "The node the API reads from is slow or failing. Onchain state on deal pages may be stale."}</p></div>
      <div class="card"><h3>Treaty contract</h3>
        <span class="big" style="font-size:1rem;font-family:var(--mono);overflow-wrap:anywhere">${h.contract ? esc(h.contract) : "Not deployed"}</span>
        <p class="small muted" style="margin:6px 0 0">${h.contract ? "" : "Until a contract is deployed there are no onchain deals."}</p></div>`;
  }

  poll(async () => {
    try { render(await api("/api/v1/health")); }
    catch (e) {
      top.innerHTML = `<div class="notice err" role="alert"><b>Could not read /api/v1/health.</b> ${esc(e.message)}</div>`;
      box.innerHTML = "";
    }
  }, 15000);
})();

