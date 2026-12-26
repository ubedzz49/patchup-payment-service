import { HttpError } from "./auth.js";

// small fetch wrapper for /internal/* calls between services, with a timeout and one retry
// on network errors (never on 4xx, so a refused call is not repeated)
export async function internalCall<T = unknown>(baseUrl: string, path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const url = `${baseUrl}${path}`;
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        method: init.method ?? (init.body ? "POST" : "GET"),
        headers: { "content-type": "application/json", "x-internal-token": process.env.INTERNAL_SERVICE_TOKEN ?? "" },
        body: init.body ? JSON.stringify(init.body) : undefined,
        signal: AbortSignal.timeout(8000),
      });
      const text = await res.text();
      const data = text ? JSON.parse(text) : {};
      if (!res.ok) throw new HttpError(res.status, data.error ?? "upstream_error", data.message ?? `${url} -> ${res.status}`);
      return data as T;
    } catch (err) {
      if (err instanceof HttpError) throw err;
      lastErr = err;
    }
  }
  throw new HttpError(502, "upstream_unreachable", String(lastErr));
}
