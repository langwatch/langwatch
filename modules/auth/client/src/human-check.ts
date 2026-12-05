import { HumanCheckFailedError } from "@langwatch/auth-contract";
import { useEffect, useState, useSyncExternalStore } from "react";

/** How long a press waits for a check still running before it goes on without a token. */
export const HUMAN_CHECK_WAIT_MS = 30_000;

/** How long a reserved token is handed out: Cloudflare accepts one for five minutes. */
export const HUMAN_CHECK_RESERVED_FOR_MS = 240_000;

/** What a page renders its Turnstile widget with: invisible unless Cloudflare asks to interact. */
export type HumanCheckWidgetProps = Readonly<{
  siteKey: string;
  /** A new round is a fresh widget: a token works once (remount with `key={round}`). */
  round: number;
  appearance: "interaction-only";
  onToken: (token: string) => void;
  onExpire: () => void;
}>;

/**
 * The tokens a page's Turnstile widgets issue, one taken per press (ADR-211 v5). A press takes
 * the token held, or waits for the next one; either way the widgets start a fresh round. With no
 * widget mounted there is no check on this page, and a press goes on without a token.
 */
export class HumanCheckTokens {
  #token: string | null = null;
  #reserved: string | null = null;
  #reservedUntil: ReturnType<typeof setTimeout> | undefined;
  #round = 0;
  #mounted = 0;
  readonly #waiters = new Set<(token: string | undefined) => void>();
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

  issued(token: string): void {
    if (this.#waiters.size > 0) this.#settle(token);
    else this.#token = token;
  }

  lapsed(): void {
    this.#token = null;
    this.#settle(undefined);
  }

  /** The token for one request; undefined where no widget is mounted or none came in time. */
  async take({ waitMs = HUMAN_CHECK_WAIT_MS }: { waitMs?: number } = {}): Promise<
    string | undefined
  > {
    if (this.#mounted === 0) return undefined;
    const held = this.#token;
    const token = held ?? (await this.#next({ waitMs }));
    this.#token = null;
    this.#round += 1;
    for (const listener of this.#listeners) listener();
    return token;
  }

  /** As `take`, but where this page runs the check and no token came, refuses like the server. */
  async require({ waitMs = HUMAN_CHECK_WAIT_MS }: { waitMs?: number } = {}): Promise<
    string | undefined
  > {
    const reserved = this.#takeReserved();
    if (reserved) return reserved;
    const checked = this.#mounted > 0;
    const token = await this.take({ waitMs });
    if (checked && !token) throw new HumanCheckFailedError({ reason: "missing" });
    return token;
  }

  /** Takes a token before an overlay covers the widget; the next `require` hands it out. */
  async reserve({ waitMs = HUMAN_CHECK_WAIT_MS }: { waitMs?: number } = {}): Promise<void> {
    this.#takeReserved();
    const token = await this.require({ waitMs });
    if (!token) return;
    this.#reserved = token;
    // Past this a token may lapse at Cloudflare before it is spent, so a fresh one is asked.
    this.#reservedUntil = setTimeout(() => this.#takeReserved(), HUMAN_CHECK_RESERVED_FOR_MS);
  }

  #takeReserved(): string | null {
    clearTimeout(this.#reservedUntil);
    const reserved = this.#reserved;
    this.#reserved = null;
    return reserved;
  }

  #next({ waitMs }: { waitMs: number }): Promise<string | undefined> {
    return new Promise((resolve) => {
      const waiter = (token: string | undefined) => {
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

  #settle(token: string | undefined): void {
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
