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
      headersOf: () => Promise<Readonly<Record<string, string>>>;
      assertStatus: (status: number) => void;
      timeoutMs: number;
      maxBytes: number;
    }>,
  ) {
    this.origin = settings.origin.replace(/\/+$/, "");
  }

  static create({
    store,
    origin,
    headersOf = async () => ({}),
    assertStatus = () => undefined,
    timeoutMs = STAFF_ACCESS_OBSERVABILITY_LIMITS.timeoutMs,
    maxBytes = STAFF_ACCESS_OBSERVABILITY_LIMITS.maxBytes,
  }: {
    store: StaffObservabilityStore;
    origin: string;
    /** The headers of one read, asked again for each. */
    headersOf?: () => Promise<Readonly<Record<string, string>>>;
    /** Refuses the statuses this store gives a meaning of its own. */
    assertStatus?: (status: number) => void;
    timeoutMs?: number;
    maxBytes?: number;
  }): HttpObservabilityStoreChannel {
    return new HttpObservabilityStoreChannel({
      store,
      origin,
      headersOf,
      assertStatus,
      timeoutMs,
      maxBytes,
    });
  }

  /** The answer's JSON, read through `understand`; an answer it cannot read is `unreadable`. */
  async readJson<Answer>({
    path,
    parameters = {},
    signal: caller,
    understand,
  }: {
    path: string;
    parameters?: Readonly<Record<string, string | number>>;
    /** Aborts when the caller goes away. */
    signal?: AbortSignal | undefined;
    understand: (json: unknown) => Answer;
  }): Promise<Answer> {
    const query = new URLSearchParams(
      Object.entries(parameters).map(([name, value]) => [name, String(value)]),
    ).toString();
    const headers = await this.settings.headersOf();
    const timeout = AbortSignal.timeout(this.settings.timeoutMs);
    const failureOf = (): StaffObservabilityStoreFailure => {
      if (caller?.aborted) return "cancelled";
      return timeout.aborted ? "timeout" : "unreachable";
    };
    let response: Response;
    try {
      response = await fetch(`${this.origin}${path}${query ? `?${query}` : ""}`, {
        headers: { accept: "application/json", ...headers },
        redirect: "manual",
        signal: caller ? AbortSignal.any([timeout, caller]) : timeout,
      });
    } catch {
      return this.fail(failureOf());
    }
    const outcome = outcomeOfStatus(response.status);
    if (outcome !== "answered") {
      await response.body?.cancel().catch(() => undefined);
      this.settings.assertStatus(response.status);
      return this.fail(outcome);
    }
    const text = await this.textOf({ response, failureOf });
    try {
      return understand(JSON.parse(text) as unknown);
    } catch {
      return this.fail("unreadable");
    }
  }

  private async textOf({
    response,
    failureOf,
  }: {
    response: Response;
    failureOf: () => StaffObservabilityStoreFailure;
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
      return this.fail(failureOf());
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
