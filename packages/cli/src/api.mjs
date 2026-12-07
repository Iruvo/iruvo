import { ApiError, UsageError } from "./errors.mjs";
import { clean } from "./format.mjs";
import { VERSION } from "./version.mjs";

export const DEFAULT_API = "https://iruvo.xyz";

export function resolveBase(flag, env = process.env) {
  const raw = (flag || env.IRUVO_API || DEFAULT_API).trim();
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new UsageError(`invalid API URL "${clean(raw, 80)}" (use --api https://host or set IRUVO_API)`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new UsageError(`API URL must be http or https, got "${u.protocol}"`);
  }
  return (u.origin + u.pathname).replace(/\/+$/, "");
}

/**
 * Minimal JSON client. Every failure becomes an ApiError with one readable line:
 * network errors, timeouts, non-JSON bodies, 4xx/5xx, 429.
 */
export function createClient({ base, fetchImpl = globalThis.fetch, timeoutMs = 15000, debug = false, log = () => {} }) {
  async function request(method, path, { query, body } = {}) {
    const url = new URL(base + path);
    for (const [k, v] of Object.entries(query || {})) {
      if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
    }
    const label = `${method} ${url.pathname}`;
    if (debug) log(`> ${method} ${url}`);
    const headers = { accept: "application/json", "user-agent": `iruvo-cli/${VERSION}` };
    if (body !== undefined) headers["content-type"] = "application/json";

    let res;
    let text;
    try {
      res = await fetchImpl(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      text = await res.text();
    } catch (err) {
      if (err && (err.name === "TimeoutError" || err.name === "AbortError")) {
        throw new ApiError(`${label} timed out after ${Math.round(timeoutMs / 1000)}s (${url.origin})`);
      }
      const why = err?.cause?.code || err?.cause?.message || err?.message || "network error";
      throw new ApiError(`cannot reach ${url.origin}: ${clean(why, 120)} (set --api or IRUVO_API if the host is wrong)`);
    }
    if (debug) log(`< HTTP ${res.status} (${text.length} bytes)`);

    let data;
    let parsed = true;
    try {
      data = text.length ? JSON.parse(text) : undefined;
      if (data === undefined) parsed = false;
    } catch {
      parsed = false;
    }

    if (res.status === 429) {
      const retry = res.headers.get("retry-after");
      const msg = parsed && data && data.error ? clean(data.error, 200) : "too many requests";
      throw new ApiError(
        `rate limited by ${url.origin} (HTTP 429): ${msg}${retry ? `; retry after ${clean(retry, 20)}s` : ""}`,
        { status: 429, code: (parsed && data && data.code) || "rate_limited" }
      );
    }
    if (!res.ok) {
      const msg = parsed && data && data.error ? clean(data.error, 240) : clean(text, 120) || res.statusText || "error";
      const code = parsed && data && data.code ? ` [${clean(data.code, 30)}]` : "";
      throw new ApiError(`${label} failed: HTTP ${res.status}: ${msg}${code}`, {
        status: res.status,
        code: parsed && data && data.code ? data.code : null,
      });
    }
    if (!parsed) {
      const type = clean(res.headers.get("content-type") || "unknown type", 60);
      throw new ApiError(`${label} returned a non-JSON response (HTTP ${res.status}, ${type})`, { status: res.status });
    }
    return data;
  }

  return {
    base,
    get: (path, query) => request("GET", path, { query }),
    post: (path, body) => request("POST", path, { body }),
  };
}
