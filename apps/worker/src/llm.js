// One adapter per vendor. Each returns { text }. The agents' words come from these real models.
// Keys live in Cloudflare secrets; a vendor without a key is simply not available (no fake fallback).

export const VENDORS = {
  openai: { label: "OpenAI", model: (env) => env.OPENAI_MODEL || "gpt-4o-mini", has: (env) => Boolean(env.OPENAI_API_KEY) },
  anthropic: { label: "Anthropic", model: (env) => env.ANTHROPIC_MODEL || "claude-3-5-haiku-latest", has: (env) => Boolean(env.ANTHROPIC_API_KEY) },
  google: { label: "Google", model: (env) => env.GEMINI_MODEL || "gemini-2.0-flash", has: (env) => Boolean(env.GEMINI_API_KEY) },
  meta: { label: "Meta (Workers AI)", model: (env) => env.WORKERS_AI_MODEL || "@cf/meta/llama-3.3-70b-instruct-fp8-fast", has: (env) => Boolean(env.AI) },
};

export const availableVendors = (env) => Object.keys(VENDORS).filter((v) => VENDORS[v].has(env));
export const modelFor = (env, vendor) => VENDORS[vendor].model(env);

async function postJson(url, headers, body, timeoutMs = 45_000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal: ctrl.signal });
    const raw = await r.text();
    if (!r.ok) throw new Error(`${new URL(url).hostname} answered ${r.status}: ${raw.slice(0, 160)}`);
    return JSON.parse(raw);
  } finally {
    clearTimeout(t);
  }
}

const ADAPTERS = {
  async openai(env, { model, system, user, maxTokens, json }) {
    const j = await postJson("https://api.openai.com/v1/chat/completions", { authorization: `Bearer ${env.OPENAI_API_KEY}` }, {
      model, temperature: 0.4, max_tokens: maxTokens,
      ...(json ? { response_format: { type: "json_object" } } : {}),
      messages: [{ role: "system", content: system }, { role: "user", content: user }],
    });
    return j.choices?.[0]?.message?.content ?? "";
  },
  async anthropic(env, { model, system, user, maxTokens }) {
    const j = await postJson("https://api.anthropic.com/v1/messages", { "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" }, {
      model, max_tokens: maxTokens, temperature: 0.4, system,
      messages: [{ role: "user", content: user }],
    });
    return (j.content || []).filter((c) => c.type === "text").map((c) => c.text).join("");
  },
  async google(env, { model, system, user, maxTokens, json }) {
    const j = await postJson(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, { "x-goog-api-key": env.GEMINI_API_KEY }, {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: user }] }],
      generationConfig: { temperature: 0.4, maxOutputTokens: maxTokens, ...(json ? { responseMimeType: "application/json" } : {}) },
    });
    return (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
  },
  async meta(env, { model, system, user, maxTokens, json, schema }) {
    // Llama breaks quotes in free-form JSON, so when a schema is known the decoder is constrained to it.
    // Without a schema, plain text is used: Workers AI json_object mode garbles escaping on longer answers.
    const rf = schema ? { type: "json_schema", json_schema: schema } : null;
    const r = await env.AI.run(model, {
      messages: [{ role: "system", content: system }, { role: "user", content: user }],
      max_tokens: maxTokens, temperature: 0.4,
      ...(rf ? { response_format: rf } : {}),
    });
    // Workers AI answers differ by model/version: a string, a parsed object (JSON mode), or OpenAI-style choices.
    const raw = typeof r === "string" ? r : (r?.response ?? r?.choices?.[0]?.message?.content ?? r?.result?.response ?? "");
    return typeof raw === "string" ? raw : JSON.stringify(raw);
  },
};

/** Real call. Tests inject `env.__llm` instead (same signature) so no network is needed. */
export async function chat(env, vendor, { system, user, maxTokens = 500, json = false, schema = null }) {
  if (env.__llm) return env.__llm(vendor, { system, user, maxTokens, json });
  if (!VENDORS[vendor]?.has(env)) throw new Error(`vendor ${vendor} is not configured`);
  const text = await ADAPTERS[vendor](env, { model: modelFor(env, vendor), system, user, maxTokens, json, schema });
  if (!String(text).trim()) throw new Error(`${vendor} returned an empty answer`);
  return String(text);
}

/** First JSON object in a model answer (models sometimes wrap it in prose or a code fence). */
export function extractJson(text) {
  const s = String(text);
  const fence = /```(?:json)?\s*([\s\S]*?)```/.exec(s);
  const body = fence ? fence[1] : s;
  const start = body.indexOf("{");
  if (start < 0) throw new Error("no JSON object in the answer");
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < body.length; i++) {
    const c = body[i];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return JSON.parse(body.slice(start, i + 1));
  }
  throw new Error("unterminated JSON object in the answer");
}
