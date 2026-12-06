/**
 * The decision model's question in the words of the tagged versioned prompt in our project
 * (ADR-223 decision 6): read at most once a minute, the last good copy kept when a later read
 * fails, and unavailable when there is none, so the sign-up is unsure and never allowed.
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

const UNAVAILABLE: SignUpDecisionPromptState = { kind: "unavailable" };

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

  private constructor(
    private readonly dependencies: Parameters<typeof SignUpDecisionPromptService.create>[0],
  ) {}

  /** One read per minute however many sign-ups ask; concurrent askers share it. */
  current(): Promise<SignUpDecisionPromptState> {
    const { source, now } = this.dependencies;
    if (!source) return Promise.resolve(UNAVAILABLE);
    const at = now();
    const fresh =
      this.#readAt !== undefined &&
      at.epochMilliseconds - this.#readAt.epochMilliseconds < SIGN_UP_DECISION_PROMPT_TTL_MS;
    if (this.#reading) return this.#reading;
    if (fresh) return Promise.resolve(this.#good ?? UNAVAILABLE);
    this.#reading ??= this.#refresh({ source, at }).finally(() => {
      this.#reading = undefined;
    });
    return this.#reading;
  }

  async #refresh({
    source,
    at,
  }: {
    source: SignUpDecisionPromptSource;
    at: Instant;
  }): Promise<SignUpDecisionPromptState> {
    this.#readAt = at;
    const read = await this.#read(source);
    if (read.kind === "ready") {
      this.#good = read;
      return read;
    }
    this.dependencies.signals.reportError(read.failure, {
      tags: { part: "sign-up-decision-prompt" },
    });
    return this.#good ?? UNAVAILABLE;
  }

  /** The failure names the handle, version and why; never the prompt's text. */
  async #read(
    source: SignUpDecisionPromptSource,
  ): Promise<Ready | Readonly<{ kind: "failed"; failure: Error }>> {
    const named = `sign-up decision prompt ${source.handle}`;
    let text;
    try {
      text = await this.dependencies.channel.read(source);
    } catch (failure) {
      return {
        kind: "failed",
        failure: new Error(`${named} could not be read`, { cause: failure }),
      };
    }
    if (text.kind === "missing") {
      return { kind: "failed", failure: new Error(`${named} has no version tagged ${source.tag}`) };
    }
    const parsed = parseSignUpDecisionPrompt({ text: text.text });
    if (parsed.kind === "invalid") {
      const failure = new Error(
        `${named} v${text.version} is not the question's shape: ${parsed.reason}`,
      );
      return { kind: "failed", failure };
    }
    return {
      kind: "ready",
      question: signUpDecisionQuestionOf({ prompt: parsed.prompt }),
      handle: source.handle,
      version: text.version,
    };
  }
}
