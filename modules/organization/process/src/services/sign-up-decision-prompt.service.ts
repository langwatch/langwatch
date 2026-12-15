/**
 * The decision model's question in the words of the tagged versioned prompt in our project
 * (ADR-223 decision 6): read at most once a minute, the last good copy served while it is read
 * again and kept when that read fails, and unavailable when there is none.
 */
import {
  parseSignUpDecisionPrompt,
  signUpDecisionQuestionOf,
  type SignUpDecisionQuestion,
} from "@langwatch/organization-contract";
import type { Instant } from "@langwatch/time";

import type {
  SignUpDecisionPromptChannel,
  SignUpDecisionPromptSource,
} from "../channels/sign-up-decision-prompt.channel.ts";
import type { OrganizationSignals } from "./organization-signals.service.ts";

/** How long one read of the prompt is used before it is read again. */
export const SIGN_UP_DECISION_PROMPT_TTL_MS = 60_000;

/**
 * How long a sign-up with no copy waits for the read: one in-process lookup, normally tens of
 * milliseconds, so 300 ms covers a slow one and leaves the classifier 1.7 of its 2 seconds.
 */
export const SIGN_UP_DECISION_PROMPT_COLD_WAIT_MS = 300;

/** A read still on its way after this has failed, so a hung read never holds the next one off. */
export const SIGN_UP_DECISION_PROMPT_READ_TIMEOUT_MS = 5_000;

/** A given-up read still unsettled this long after it started no longer holds the next one off. */
export const SIGN_UP_DECISION_PROMPT_UNSETTLED_CAP_MS = 120_000;

/** The question to ask and the prompt version it came from (ids only), or that there is none. */
export type SignUpDecisionPromptState =
  | Readonly<{
      kind: "ready";
      question: SignUpDecisionQuestion;
      handle: string;
      version: number;
    }>
  | Readonly<{ kind: "unavailable" }>;

type Ready = Extract<SignUpDecisionPromptState, { kind: "ready" }>;

/** Why a read gave no good copy, sent as the reported failure's `reason` tag. */
type FailureReason =
  | "read_failed"
  | "read_timed_out"
  | "read_unsettled"
  | "missing"
  | "invalid"
  | "first_read_slow";

type Failed = Readonly<{ kind: "failed"; failure: Error; reason: FailureReason }>;

const UNAVAILABLE: SignUpDecisionPromptState = { kind: "unavailable" };

const PART = "sign-up-decision-prompt";

export class SignUpDecisionPromptService {
  static create(dependencies: {
    channel: SignUpDecisionPromptChannel;
    /** Unset, there is no prompt to read: the deployment runs without the decision model. */
    source: SignUpDecisionPromptSource | undefined;
    signals: Pick<OrganizationSignals, "reportError">;
    now: () => Instant;
  }): SignUpDecisionPromptService {
    return new SignUpDecisionPromptService(dependencies);
  }

  #good: Ready | undefined;
  #readAt: Instant | undefined;
  #reading: Promise<SignUpDecisionPromptState> | undefined;
  #slowReported: Promise<SignUpDecisionPromptState> | undefined;
  /** A read given up at 5 s may hold a connection: the next waits on it, 2 minutes at most. */
  #unsettled: Readonly<{ read: Promise<unknown>; since: Instant }> | undefined;

  private constructor(
    private readonly dependencies: Parameters<typeof SignUpDecisionPromptService.create>[0],
  ) {}

  /** One read per minute however many sign-ups ask; only one with no good copy waits on it. */
  current(): Promise<SignUpDecisionPromptState> {
    const { source } = this.dependencies;
    if (!source) return Promise.resolve(UNAVAILABLE);
    this.#refreshIfDue({ source });
    if (this.#good) return Promise.resolve(this.#good);
    if (this.#reading) return this.#waitBriefly({ reading: this.#reading, source });
    return Promise.resolve(UNAVAILABLE);
  }

  /** Starts the first read as the process starts, without waiting on it; it never throws. */
  warm(): void {
    const { source } = this.dependencies;
    if (source) this.#refreshIfDue({ source });
  }

  #refreshIfDue({ source }: { source: SignUpDecisionPromptSource }): void {
    const at = this.dependencies.now();
    const fresh =
      this.#readAt !== undefined &&
      at.epochMilliseconds - this.#readAt.epochMilliseconds < SIGN_UP_DECISION_PROMPT_TTL_MS;
    if (fresh || this.#reading || this.#heldOff({ source, at })) return;
    this.#reading = this.#refresh({ source, at })
      .catch(() => this.#good ?? UNAVAILABLE)
      .finally(() => {
        this.#reading = undefined;
      });
  }

  /** Whether a given-up read holds the next one off; past the cap it is reported and let go. */
  #heldOff({ source, at }: { source: SignUpDecisionPromptSource; at: Instant }): boolean {
    const unsettled = this.#unsettled;
    if (!unsettled) return false;
    const age = at.epochMilliseconds - unsettled.since.epochMilliseconds;
    if (age < SIGN_UP_DECISION_PROMPT_UNSETTLED_CAP_MS) return true;
    this.#unsettled = undefined;
    const failure = new Error(
      `sign-up decision prompt ${source.handle} read has not settled in ${age} ms; reading again`,
    );
    this.#reportFailure({ failure, reason: "read_unsettled" });
    return false;
  }

  async #refresh({
    source,
    at,
  }: {
    source: SignUpDecisionPromptSource;
    at: Instant;
  }): Promise<SignUpDecisionPromptState> {
    this.#readAt = at;
    const read = await this.#readWithin(source);
    if (read.kind === "ready") {
      this.#good = read;
      return read;
    }
    this.#reportFailure({ failure: read.failure, reason: read.reason });
    return this.#good ?? UNAVAILABLE;
  }

  /** With no good copy the sign-up waits a moment; the read carries on for the ones after it. */
  async #waitBriefly({
    reading,
    source,
  }: {
    reading: Promise<SignUpDecisionPromptState>;
    source: SignUpDecisionPromptSource;
  }): Promise<SignUpDecisionPromptState> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<"waited">((resolve) => {
      timer = setTimeout(() => resolve("waited"), SIGN_UP_DECISION_PROMPT_COLD_WAIT_MS);
    });
    try {
      const state = await Promise.race([reading, waited]);
      if (state !== "waited") return state;
      if (this.#slowReported !== reading) {
        this.#slowReported = reading;
        const failure = new Error(
          `sign-up decision prompt ${source.handle} was not read within ${SIGN_UP_DECISION_PROMPT_COLD_WAIT_MS} ms`,
        );
        this.#reportFailure({ failure, reason: "first_read_slow" });
      }
      return UNAVAILABLE;
    } finally {
      clearTimeout(timer);
    }
  }

  async #readWithin(source: SignUpDecisionPromptSource): Promise<Ready | Failed> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<Failed>((resolve) => {
      timer = setTimeout(() => {
        const failure = new Error(
          `sign-up decision prompt ${source.handle} was not read within ${SIGN_UP_DECISION_PROMPT_READ_TIMEOUT_MS} ms`,
        );
        resolve({ kind: "failed", failure, reason: "read_timed_out" });
      }, SIGN_UP_DECISION_PROMPT_READ_TIMEOUT_MS);
    });
    try {
      return await Promise.race([this.#read(source), timedOut]);
    } finally {
      clearTimeout(timer);
    }
  }

  #reportFailure({ failure, reason }: { failure: Error; reason: FailureReason }): void {
    this.dependencies.signals.reportError(failure, { tags: { part: PART, reason } });
  }

  /** The failure names the handle, version and why; never the prompt's text. */
  async #read(source: SignUpDecisionPromptSource): Promise<Ready | Failed> {
    const named = `sign-up decision prompt ${source.handle}`;
    let text;
    try {
      const reading = this.dependencies.channel.read(source);
      this.#unsettled = { read: reading, since: this.dependencies.now() };
      const settle = () => {
        if (this.#unsettled?.read === reading) this.#unsettled = undefined;
      };
      void reading.then(settle, settle);
      text = await reading;
    } catch (failure) {
      return {
        kind: "failed",
        failure: new Error(`${named} could not be read`, { cause: failure }),
        reason: "read_failed",
      };
    }
    if (text.kind === "missing") {
      const failure = new Error(`${named} has no version tagged ${source.tag}`);
      return { kind: "failed", failure, reason: "missing" };
    }
    const parsed = parseSignUpDecisionPrompt({ text: text.text });
    if (parsed.kind === "invalid") {
      const failure = new Error(
        `${named} v${text.version} is not the question's shape: ${parsed.reason}`,
      );
      return { kind: "failed", failure, reason: "invalid" };
    }
    return {
      kind: "ready",
      question: signUpDecisionQuestionOf({ prompt: parsed.prompt }),
      handle: source.handle,
      version: text.version,
    };
  }
}
