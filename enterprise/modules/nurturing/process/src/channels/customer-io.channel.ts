import type {
  CioBatchCall,
  CioEventName,
  CioOrgTraits,
  CioPersonTraits,
} from "@langwatch/enterprise-nurturing-contract";

export type CustomerIoChannelOptions = {
  config: {
    customerIoApiKey?: string;
    customerIoRegion?: string;
    customerIoBaseUrl?: string;
  };
  fetchFn?: typeof fetch;
  /** Where failed calls are logged; absent, the channel's own logger. */
  logger?: { error(payload: Record<string, unknown>, message: string): void };
  errorReporter?: { capture(error: Error, context?: Record<string, unknown>): void };
};

/** A call Customer.io did not take; `status` is undefined when no answer came. */
export class CustomerIoCallError extends Error {
  readonly status: number | undefined;

  constructor({ path, status, cause }: { path: string; status?: number; cause?: unknown }) {
    const reason = status === undefined ? `no answer (${String(cause)})` : `HTTP ${status}`;
    super(`Customer.io ${path} failed: ${reason}`, { cause });
    this.name = "CustomerIoCallError";
    this.status = status;
  }
}

export abstract class CustomerIoChannel {
  abstract identifyUser(input: { userId: string; traits: Partial<CioPersonTraits> }): Promise<void>;
  abstract trackEvent(input: {
    userId: string;
    event: CioEventName;
    properties?: Record<string, unknown>;
    messageId?: string;
  }): Promise<void>;
  abstract groupUser(input: {
    userId: string;
    groupId: string;
    traits?: Partial<CioOrgTraits>;
  }): Promise<void>;
  abstract batch(calls: CioBatchCall[]): Promise<void>;
  /**
   * Sets traits on a person Customer.io already holds and never creates one; rejects when
   * Customer.io did not take the call. Only the email verified sync calls it.
   */
  abstract updatePersonOrThrow(input: {
    userId: string;
    traits: Partial<CioPersonTraits>;
  }): Promise<void>;

  /** False when every call would be dropped unsent, so a caller can skip work done only for one. */
  isEnabled(): boolean {
    return true;
  }

  /**
   * As trackEvent, but rejects when the channel knows Customer.io did not take the track, for the
   * one caller that gives a claim back on failure. A channel that cannot tell resolves as
   * trackEvent does.
   */
  trackEventOrThrow(input: Parameters<CustomerIoChannel["trackEvent"]>[0]): Promise<void> {
    return this.trackEvent(input);
  }

  /**
   * As batch, but rejects when the channel knows Customer.io did not take it; as
   * trackEventOrThrow.
   */
  batchOrThrow(calls: CioBatchCall[]): Promise<void> {
    return this.batch(calls);
  }
}
