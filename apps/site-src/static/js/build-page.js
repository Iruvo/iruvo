(() => {
  const { api, esc } = IR;
  const btn = document.getElementById("schema-load");
  const out = document.getElementById("schema-out");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    out.textContent = "Loading…";
    try {
      const s = await api("/api/v1/schema/treaty");
      out.innerHTML = `<code>${esc(JSON.stringify(s, null, 2))}</code>`;
    } catch (e) {
      out.textContent = `Could not load: ${e.message}`;
    } finally { btn.disabled = false; }
  });
})();
