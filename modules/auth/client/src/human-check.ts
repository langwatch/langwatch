import { HumanCheckFailedError } from "@langwatch/auth-contract";
import { nowEpochMs } from "@langwatch/time";
import { useEffect, useState, useSyncExternalStore } from "react";

/** How long a press waits for a check still running before it goes on without a token. */
export const HUMAN_CHECK_WAIT_MS = 30_000;

/** How long after Cloudflare issued it a token may still be spent later: it accepts one 300 s. */
export const HUMAN_CHECK_FRESH_FOR_MS = 240_000;

/** What a page renders its Turnstile widget with: invisible unless Cloudflare asks to interact. */
export type HumanCheckWidgetProps = Readonly<{
  siteKey: string;
  /** A new round is a fresh widget: a token works once (remount with `key={round}`). */
  round: number;
  appearance: "interaction-only";
  onToken: (token: string) => void;
  onExpire: () => void;
}>;

/** One token and when it arrived, on the page's steady clock and on the wall clock. */
type IssuedToken = Readonly<{ value: string; steadyAt: number; wallAt: number }>;

/**
 * Young enough to spend later: Cloudflare refuses a token 300 s after it issued it. The steady
 * clock may stop while the device sleeps and the wall clock may jump, so both must agree.
 */
function isFresh(token: IssuedToken): boolean {
  const wall = nowEpochMs() - token.wallAt;
  const steady = performance.now() - token.steadyAt;
  return wall >= 0 && wall < HUMAN_CHECK_FRESH_FOR_MS && steady < HUMAN_CHECK_FRESH_FOR_MS;
}

/**
 * The tokens a page's Turnstile widgets issue, one taken per press (ADR-211 v5). A press takes
 * the token held, or waits for the next one; either way the widgets start a fresh round. With no
 * widget mounted there is no check on this page, and a press goes on without a token.
 */
export class HumanCheckTokens {
  #token: IssuedToken | null = null;
  #reserved: IssuedToken | null = null;
  #round = 0;
  #mounted = 0;
  readonly #waiters = new Set<(token: IssuedToken | undefined) => void>();
  readonly #listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly round = (): number => this.#round;

  /** A widget came on the page; the returned function takes it off again. */
  mount(): () => void {
    this.#mounted += 1;
    return () => {
      this.#mounted -= 1;
      if (this.#mounted === 0) {
        this.#token = null;
        this.#settle(undefined);
      }
    };
  }

  issued(value: string): void {
    const token: IssuedToken = { value, steadyAt: performance.now(), wallAt: nowEpochMs() };
    // One token serves one press: the next waiter gets the round this press starts.
    const [first] = this.#waiters;
    if (!first) {
      this.#token = token;
      return;
    }
    this.#waiters.delete(first);
    first(token);
  }

  lapsed(): void {
    this.#token = null;
    this.#settle(undefined);
  }

  /** The token for one request; undefined where no widget is mounted or none came in time. */
  async take({ waitMs = HUMAN_CHECK_WAIT_MS }: { waitMs?: number } = {}): Promise<
    string | undefined
  > {
    return (await this.#takeIssued({ waitMs }))?.value;
  }

  /**
   * A fresh token, refusing like the server where this page runs the check and none came. A
   * reservation is spent first; a stale one refuses at once, so nothing waits under a dialog.
   */
  async require({ waitMs = HUMAN_CHECK_WAIT_MS }: { waitMs?: number } = {}): Promise<
    string | undefined
  > {
    const reserved = this.#reserved;
    this.#reserved = null;
    if (reserved && isFresh(reserved)) return reserved.value;
    if (reserved) throw new HumanCheckFailedError({ reason: "missing" });
    return (await this.#takeFresh({ waitMs }))?.value;
  }

  /** Takes a fresh token before an overlay covers the widget; the next `require` spends it. */
  async reserve({ waitMs = HUMAN_CHECK_WAIT_MS }: { waitMs?: number } = {}): Promise<void> {
    this.#reserved = null;
    this.#reserved = (await this.#takeFresh({ waitMs })) ?? null;
  }

  /** A token young enough to spend later, refusing where the page's check gave none. */
  async #takeFresh({ waitMs }: { waitMs: number }): Promise<IssuedToken | undefined> {
    const checked = this.#mounted > 0;
    let token = await this.#takeIssued({ waitMs });
    if (token && !isFresh(token)) token = await this.#takeIssued({ waitMs });
    if (checked && !(token && isFresh(token))) {
      throw new HumanCheckFailedError({ reason: "missing" });
    }
    return token;
  }

  async #takeIssued({ waitMs }: { waitMs: number }): Promise<IssuedToken | undefined> {
    if (this.#mounted === 0) return undefined;
    const token = this.#token ?? (await this.#next({ waitMs }));
    this.#token = null;
    this.#round += 1;
    for (const listener of this.#listeners) listener();
    return token;
  }

  #next({ waitMs }: { waitMs: number }): Promise<IssuedToken | undefined> {
    return new Promise((resolve) => {
      const waiter = (token: IssuedToken | undefined) => {
        clearTimeout(timer);
        resolve(token);
      };
      const timer = setTimeout(() => {
        this.#waiters.delete(waiter);
        resolve(undefined);
      }, waitMs);
      this.#waiters.add(waiter);
    });
  }

  #settle(token: IssuedToken | undefined): void {
    const waiters = [...this.#waiters];
    this.#waiters.clear();
    for (const waiter of waiters) waiter(token);
  }
}

/** Mounts a widget on `tokens` while this component shows; null where the page has no site key. */
export function useHumanCheckWidget({
  tokens,
  siteKey,
}: {
  tokens: HumanCheckTokens;
  siteKey: string | null | undefined;
}): HumanCheckWidgetProps | null {
  const round = useSyncExternalStore(tokens.subscribe, tokens.round, tokens.round);
  useEffect(() => (siteKey ? tokens.mount() : undefined), [tokens, siteKey]);
  if (!siteKey) return null;
  return {
    siteKey,
    round,
    appearance: "interaction-only",
    onToken: (token) => tokens.issued(token),
    onExpire: () => tokens.lapsed(),
  };
}

/**
 * Render `widget` with the design system's TurnstileChallenge and send `takeToken()` as the
 * `captchaToken`. Before buying seats, `requireToken()` throws rather than go on without one;
 * `reserveToken()` takes it before a dialog covers the widget, for `requireToken()` to hand out.
 */
export function useHumanCheck({ siteKey }: { siteKey: string | null | undefined }): {
  widget: HumanCheckWidgetProps | null;
  takeToken: () => Promise<string | undefined>;
  requireToken: () => Promise<string | undefined>;
  reserveToken: () => Promise<void>;
} {
  const [tokens] = useState(() => new HumanCheckTokens());
  return {
    widget: useHumanCheckWidget({ tokens, siteKey }),
    takeToken: () => tokens.take(),
    requireToken: () => tokens.require(),
    reserveToken: () => tokens.reserve(),
  };
}

/** The request field a taken token rides in; nothing at all where no check ran. */
export function withCaptchaToken(token: string | undefined): { captchaToken?: string } {
  return token ? { captchaToken: token } : {};
}
