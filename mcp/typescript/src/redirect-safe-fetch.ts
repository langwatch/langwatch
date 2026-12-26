/**
 * Redirects followed by hand. `fetch` keeps custom headers such as X-Auth-Token, and any request
 * body, on a cross-origin hop, so every call that carries the API key or a body goes through here.
 */
const MAX_REDIRECTS = 20;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const KEY_HEADERS = new Set(["x-auth-token", "authorization"]);
const BODY_HEADERS = new Set(["content-type", "content-length", "content-encoding"]);

/** A redirect this module will not follow, refused by a stable code. */
export class RedirectRefusedError extends Error {
  readonly status = 0;

  constructor(
    message: string,
    readonly code: string,
  ) {
    super(`${message}\nCode: ${code}`);
    this.name = "RedirectRefusedError";
  }
}

type RequestHop = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
};

/**
 * `drop-key` follows a cross-origin redirect without the key (a body is still refused);
 * `refuse` never contacts another origin. `keyDropped` says the answer came from one.
 */
export async function fetchKeepingKeyOnOrigin({
  url,
  method,
  headers,
  body,
  signal,
  crossOrigin,
  fetchImpl = fetch,
}: {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  crossOrigin: "drop-key" | "refuse";
  fetchImpl?: typeof fetch;
}): Promise<{ response: Response; keyDropped: boolean }> {
  const origin = new URL(url).origin;
  let hop: RequestHop = { url, method, headers, body };
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    const target = new URL(hop.url).origin;
    const crossing = target !== origin;
    if (crossing && (crossOrigin === "refuse" || hop.body !== undefined)) {
      throw new RedirectRefusedError(
        `The LangWatch endpoint at ${origin} redirected to ${target}; the request was not sent there.`,
        "cross_origin_redirect_refused",
      );
    }
    const response = await fetchImpl(hop.url, {
      method: hop.method,
      headers: crossing ? withoutKey(hop.headers) : hop.headers,
      redirect: "manual",
      ...(signal ? { signal } : {}),
      ...(hop.body !== undefined ? { body: hop.body } : {}),
    });
    const location = response.headers?.get("location");
    if (!REDIRECT_STATUSES.has(response.status) || !location) {
      return { response, keyDropped: crossing };
    }
    await response.body?.cancel().catch(() => undefined);
    hop = nextHop({ hop, status: response.status, location });
  }
  throw new RedirectRefusedError(
    `The LangWatch endpoint at ${origin} redirected more than ${MAX_REDIRECTS} times.`,
    "too_many_redirects",
  );
}

const withoutHeaders = (
  headers: Record<string, string>,
  names: Set<string>,
): Record<string, string> =>
  Object.fromEntries(Object.entries(headers).filter(([name]) => !names.has(name.toLowerCase())));

const withoutKey = (headers: Record<string, string>): Record<string, string> =>
  withoutHeaders(headers, KEY_HEADERS);

/** The next hop as fetch makes it: HTTP only; 303, and 301/302 after a POST, become a GET. */
function nextHop({
  hop,
  status,
  location,
}: {
  hop: RequestHop;
  status: number;
  location: string;
}): RequestHop {
  let url: URL | undefined;
  try {
    url = new URL(location, hop.url);
  } catch {
    url = undefined;
  }
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) {
    throw new RedirectRefusedError(
      `The LangWatch endpoint redirected to ${location}, which is not an HTTP URL.`,
      "invalid_redirect",
    );
  }
  const toGet = status === 303 || (status <= 302 && hop.method === "POST");
  if (!toGet) return { ...hop, url: url.toString() };
  return {
    url: url.toString(),
    method: "GET",
    headers: withoutHeaders(hop.headers, BODY_HEADERS),
    body: undefined,
  };
}
