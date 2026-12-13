import type { INetworkModule, NetworkRequestOptions, NetworkResponse } from "@azure/msal-node";

export type Fetch = typeof globalThis.fetch;

const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * MSAL's HTTP calls through `fetch`, so one seam serves sign-in, refresh and Graph in tests.
 * Bodies are returned to MSAL only; nothing here logs.
 */
export function createFetchNetworkModule(fetchImpl: Fetch): INetworkModule {
  const send = async <T>(
    method: "GET" | "POST",
    url: string,
    options: NetworkRequestOptions | undefined,
    timeout: number | undefined,
  ): Promise<NetworkResponse<T>> => {
    const response = await fetchImpl(url, {
      method,
      headers: options?.headers ?? {},
      ...(method === "POST" ? { body: options?.body ?? "" } : {}),
      signal: AbortSignal.timeout(Math.ceil(Math.max(1, timeout ?? DEFAULT_TIMEOUT_MS))),
    });
    const headers: Record<string, string> = {};
    response.headers.forEach((value, name) => {
      headers[name.toLowerCase()] = value;
    });
    const raw = await response.text();
    let body: unknown;
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch {
      body = {};
    }
    return { headers, body: body as T, status: response.status };
  };
  return {
    sendGetRequestAsync: (url, options, timeout) => send("GET", url, options, timeout),
    sendPostRequestAsync: (url, options) => send("POST", url, options, undefined),
  };
}
