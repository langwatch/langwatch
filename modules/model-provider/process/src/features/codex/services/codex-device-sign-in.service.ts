import { generate } from "@langwatch/ksuid";
import {
  CODEX_SIGN_IN_TTL_MS,
  CodexAuthError,
  type CodexTokenKeys,
  type ModelProviderCodexDeviceSignIn,
} from "@langwatch/model-provider-contract";
import { isEmailUnconfigured, type NotificationService } from "@langwatch/notification-contract";
import type { UserApi } from "@langwatch/user-contract";

import type { ModelProviderCodexSignInRepository } from "../../../repositories/model-provider-codex-sign-in.repository.ts";
import type { ModelProviderRateLimitRepository } from "../../../repositories/model-provider-rate-limit.repository.ts";
import { codexApproverVerdict } from "../../../rules/codex-approver.rules.ts";
import type { CodexPollResult } from "./codex-account.service.ts";

/** The issuer's two answers this service asks for. */
export interface CodexDeviceIssuer {
  startDeviceSignIn(): Promise<ModelProviderCodexDeviceSignIn>;
  pollDeviceSignIn(
    input: Readonly<{ deviceAuthId: string; userCode: string }>,
  ): Promise<CodexPollResult>;
}

/** A browser polls every few seconds; these windows leave it room and stop a loop. */
const START_WINDOW = { windowSeconds: 600, max: 10 } as const;
const POLL_WINDOW = { windowSeconds: 60, max: 30 } as const;
/** Covers asking the issuer, the token exchange and the provider write. */
const COMPLETION_CLAIM_SECONDS = 60;

/** One poll's verdict: still waiting, or the starter's own approved tokens, stored. */
type CodexDeviceSignInPoll<Stored> =
  | Readonly<{ status: "pending" }>
  | Readonly<{ status: "complete"; keys: CodexTokenKeys; stored: Stored }>;

/**
 * The Codex device sign-in bound to the person who started it (ADR-002): one live code per
 * project, polled only by its starter, metered per user and project, and spent only when the
 * approving OpenAI account carries the starter's confirmed email.
 */
export class CodexDeviceSignInService {
  static create(input: {
    issuer: CodexDeviceIssuer;
    signIns: ModelProviderCodexSignInRepository;
    limiter: ModelProviderRateLimitRepository;
    users: UserApi;
    notifications: NotificationService;
  }): CodexDeviceSignInService {
    return new CodexDeviceSignInService(input);
  }

  readonly #issuer: CodexDeviceIssuer;
  readonly #signIns: ModelProviderCodexSignInRepository;
  readonly #limiter: ModelProviderRateLimitRepository;
  readonly #users: UserApi;
  readonly #notifications: NotificationService;

  private constructor(input: {
    issuer: CodexDeviceIssuer;
    signIns: ModelProviderCodexSignInRepository;
    limiter: ModelProviderRateLimitRepository;
    users: UserApi;
    notifications: NotificationService;
  }) {
    this.#issuer = input.issuer;
    this.#signIns = input.signIns;
    this.#limiter = input.limiter;
    this.#users = input.users;
    this.#notifications = input.notifications;
  }

  async start(input: {
    projectId: string;
    userId: string;
  }): Promise<ModelProviderCodexDeviceSignIn> {
    await this.#assertWithinWindow({ step: "start", ...input, window: START_WINDOW });

    const device = await this.#issuer.startDeviceSignIn();
    await this.#signIns.save({
      projectId: input.projectId,
      deviceAuthId: device.deviceAuthId,
      userCode: device.userCode,
      startedBy: input.userId,
      ttlSeconds: Math.floor(CODEX_SIGN_IN_TTL_MS / 1000),
    });

    return device;
  }

  /**
   * Polls the live code and stores approved tokens with `store`, holding the project's completion
   * claim throughout, so a newer sign-in always writes after an older one (ADR-002).
   */
  async poll<Stored>(input: {
    projectId: string;
    userId: string;
    deviceAuthId: string;
    userCode: string;
    store: (keys: CodexTokenKeys) => Promise<Stored>;
  }): Promise<CodexDeviceSignInPoll<Stored>> {
    await this.#assertWithinWindow({ step: "poll", ...input, window: POLL_WINDOW });

    const [pending] = await this.#signIns.findPending({ projectId: input.projectId });
    const isTheLiveCode =
      pending !== void 0 &&
      pending.startedBy === input.userId &&
      pending.deviceAuthId === input.deviceAuthId &&
      pending.userCode === input.userCode;
    if (!isTheLiveCode) throw expired();

    const claim = { projectId: input.projectId, holder: generate("codexclaim").toString() };
    const claimed = await this.#signIns.claimCompletion({
      ...claim,
      ttlSeconds: COMPLETION_CLAIM_SECONDS,
    });
    if (!claimed) return { status: "pending" };
    try {
      return await this.#complete({ ...input, claim });
    } finally {
      await this.#signIns.releaseCompletion(claim);
    }
  }

  async #complete<Stored>(input: {
    projectId: string;
    userId: string;
    deviceAuthId: string;
    userCode: string;
    store: (keys: CodexTokenKeys) => Promise<Stored>;
    claim: Readonly<{ projectId: string; holder: string }>;
  }): Promise<CodexDeviceSignInPoll<Stored>> {
    const answer = await this.#issuer.pollDeviceSignIn({
      deviceAuthId: input.deviceAuthId,
      userCode: input.userCode,
    });
    if (answer.status === "pending") return answer;

    const spent = await this.#signIns.spend({
      projectId: input.projectId,
      deviceAuthId: input.deviceAuthId,
    });
    if (!spent) throw expired();

    const starter = await this.#users.findById({ id: input.userId });
    const verdict = codexApproverVerdict({
      approverEmail: answer.keys.CODEX_EMAIL,
      approverEmailUnverified: answer.emailUnverified,
      starterEmail: starter?.email ?? null,
      starterEmailConfirmed: starter?.emailVerified === true || (await this.#hasNoEmail()),
    });
    if (verdict === "other_account") {
      throw new CodexAuthError(
        "account_mismatch",
        "the approving OpenAI account does not use the starter's email",
      );
    }
    if (verdict === "starter_unconfirmed") {
      throw new CodexAuthError(
        "email_unconfirmed",
        "the starter's LangWatch email is not confirmed",
      );
    }

    if (!(await this.#signIns.holdsCompletion(input.claim))) throw expired();

    return { status: "complete", keys: answer.keys, stored: await input.store(answer.keys) };
  }

  async #hasNoEmail(): Promise<boolean> {
    return isEmailUnconfigured({ mail: await this.#notifications.getMailDelivery() });
  }

  async #assertWithinWindow(input: {
    step: "start" | "poll";
    projectId: string;
    userId: string;
    window: Readonly<{ windowSeconds: number; max: number }>;
  }): Promise<void> {
    const decision = await this.#limiter.consume({
      key: `codex-sign-in:${input.step}:${input.projectId}:${input.userId}`,
      ...input.window,
    });
    if (!decision.allowed) {
      throw new CodexAuthError("rate_limited", `too many Codex sign-in ${input.step} calls`);
    }
  }
}

function expired(): CodexAuthError {
  return new CodexAuthError("sign_in_expired", "no live sign-in holds this code for this caller");
}
