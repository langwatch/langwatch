/** ADR-177 decision 9 and ADR-201 §8: one read audit per key per five minutes. */
export const READ_AUDIT_WINDOW_MS = 5 * 60 * 1000;

/** Bound on remembered keys; only caps memory, the window does the rest. */
const MAX_REMEMBERED_READS = 10_000;

/**
 * A per-process window over read audits: repeat and concurrent reads of one key send once; a
 * failed send is passed on and not remembered. What a key means is the caller's.
 */
export class AuthzReadAuditWindowService {
  static create({
    windowMs = READ_AUDIT_WINDOW_MS,
    now = Date.now,
  }: { windowMs?: number; now?: () => number } = {}): AuthzReadAuditWindowService {
    return new AuthzReadAuditWindowService(windowMs, now);
  }

  /** Key to the time its window closes. */
  readonly #recorded = new Map<string, number>();
  readonly #inFlight = new Map<string, Promise<void>>();

  private constructor(
    private readonly windowMs: number,
    private readonly now: () => number,
  ) {}

  once({ key, send }: { key: string; send: () => Promise<void> }): Promise<void> {
    if (this.holds(key)) return Promise.resolve();
    const pending = this.#inFlight.get(key);
    if (pending) return pending;

    const flight = send()
      .then(() => this.note(key))
      .finally(() => this.#inFlight.delete(key));
    this.#inFlight.set(key, flight);
    return flight;
  }

  /** Whether the key was sent or noted here and its window is still open. */
  holds(key: string): boolean {
    const closesAt = this.#recorded.get(key);
    if (closesAt === undefined) return false;
    if (this.now() < closesAt) return true;
    this.#recorded.delete(key);
    return false;
  }

  /** Opens the key's window without sending anything, for a read another key's record covers. */
  note(key: string): void {
    this.noteSince({ key, sinceMs: this.now() });
  }

  /** As `note`, for a window that opened earlier: another process recorded the read then. */
  noteSince({ key, sinceMs }: { key: string; sinceMs: number }): void {
    if (this.#recorded.size >= MAX_REMEMBERED_READS) {
      const oldest = this.#recorded.keys().next().value;
      if (oldest !== undefined) this.#recorded.delete(oldest);
    }
    this.#recorded.set(key, sinceMs + this.windowMs);
  }
}
