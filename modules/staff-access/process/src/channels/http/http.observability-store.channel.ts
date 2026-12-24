import {
  STAFF_ACCESS_OBSERVABILITY_LIMITS,
  StaffObservabilityStoreUnavailableError,
  type StaffObservabilityStore,
  type StaffObservabilityStoreFailure,
} from "@langwatch/staff-access-contract";

/**
 * One bounded GET against an observability store at the deployment's own origin: no redirect is
 * followed, so a token is never sent elsewhere, and the answer is read up to a byte cap inside
 * one timeout. Failures carry a reason code, never the store's words.
 */
export class HttpObservabilityStoreChannel {
  private readonly origin: string;

  private constructor(
    private readonly settings: Readonly<{
      store: StaffObservabilityStore;
      origin: string;
      headers: Readonly<Record<string, string>>;
      timeoutMs: number;
      maxBytes: number;
    }>,
  ) {
    this.origin = settings.origin.replace(/\/+$/, "");
  }

  static create({
    store,
    origin,
    headers = {},
    timeoutMs = STAFF_ACCESS_OBSERVABILITY_LIMITS.timeoutMs,
    maxBytes = STAFF_ACCESS_OBSERVABILITY_LIMITS.maxBytes,
  }: {
    store: StaffObservabilityStore;
    origin: string;
    headers?: Readonly<Record<string, string>>;
    timeoutMs?: number;
    maxBytes?: number;
  }): HttpObservabilityStoreChannel {
    return new HttpObservabilityStoreChannel({ store, origin, headers, timeoutMs, maxBytes });
  }

  /** The answer's JSON, read through `understand`; an answer it cannot read is `unreadable`. */
  async readJson<Answer>({
    path,
    parameters = {},
    understand,
  }: {
    path: string;
    parameters?: Readonly<Record<string, string | number>>;
    understand: (json: unknown) => Answer;
  }): Promise<Answer> {
    const query = new URLSearchParams(
      Object.entries(parameters).map(([name, value]) => [name, String(value)]),
    ).toString();
    const timeout = AbortSignal.timeout(this.settings.timeoutMs);
    let response: Response;
    try {
      response = await fetch(`${this.origin}${path}${query ? `?${query}` : ""}`, {
        headers: { accept: "application/json", ...this.settings.headers },
        redirect: "manual",
        signal: timeout,
      });
    } catch {
      return this.fail(timeout.aborted ? "timeout" : "unreachable");
    }
    const outcome = outcomeOfStatus(response.status);
    if (outcome !== "answered") {
      await response.body?.cancel().catch(() => undefined);
      return this.fail(outcome);
    }
    const text = await this.textOf({ response, timeout });
    try {
      return understand(JSON.parse(text) as unknown);
    } catch {
      return this.fail("unreadable");
    }
  }

  private async textOf({
    response,
    timeout,
  }: {
    response: Response;
    timeout: AbortSignal;
  }): Promise<string> {
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      for await (const chunk of response.body ?? []) {
        bytes += chunk.byteLength;
        if (bytes > this.settings.maxBytes) break;
        chunks.push(chunk);
      }
    } catch {
      return this.fail(timeout.aborted ? "timeout" : "unreachable");
    }
    if (bytes > this.settings.maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      return this.fail("too_large");
    }
    return new TextDecoder().decode(Buffer.concat(chunks));
  }

  private fail(reason: StaffObservabilityStoreFailure): never {
    throw new StaffObservabilityStoreUnavailableError({ store: this.settings.store, reason });
  }
}

function outcomeOfStatus(status: number): StaffObservabilityStoreFailure | "answered" {
  if (status >= 200 && status < 300) return "answered";
  if (status >= 300 && status < 400) return "redirected";
  return status >= 400 && status < 500 ? "refused" : "failed";
}
