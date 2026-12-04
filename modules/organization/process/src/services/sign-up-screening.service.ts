/**
 * One screening per sign-up, at the last check before a door writes the account (ADR-219). Watch
 * mode records each verdict and refuses nobody. Spec: specs/auth/sign-up-screening.feature
 */
import { PLATFORM_TENANT_ID } from "@langwatch/authz-contract";
import type { EventingCommandSender } from "@langwatch/eventing";
import type {
  SignUpScreening,
  SignUpScreeningDecision,
  SignUpScreeningMode,
  SignUpScreeningRequest,
  SignUpScreeningResult,
} from "@langwatch/organization-contract";
import type { Instant } from "@langwatch/time";

import type { RecordSignUpScreenedCommandData } from "../eventing/sign-up-screening.events.ts";
import type {
  SignUpAttemptRepository,
  SignUpAttemptRow,
} from "../repositories/sign-up-attempt.repository.ts";
import {
  answerForInvitation,
  screenByRules,
  type SignUpScreeningFacts,
} from "../rules/sign-up-screening.rules.ts";
import type { OrganizationSignals } from "./organization-signals.service.ts";

/** A repeat screening of one address inside this window returns the first verdict. */
export const SIGN_UP_SCREENING_REUSE_MS = 30 * 60 * 1000;
/** How long an attempt's address and name are kept (ADR-219 constants). */
export const SIGN_UP_ATTEMPT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
/** The most of the address or the name the decision model is shown. */
export const SIGN_UP_MODEL_INPUT_CAP = 200;

/** Layer 4: asked only between the score's bands; a failure answers `unsure`. */
export type SignUpDecisionModel = Readonly<{
  decide(input: Readonly<{ email: string; name: string | null }>): Promise<SignUpScreeningDecision>;
}>;

/**
 * The decision model's seam: model-provider has no platform operation yet (ADR-219 decision 6),
 * so between the bands the answer is `unsure`, which lets the person in under review.
 */
export const UNSURE_UNTIL_MODEL_PROVIDER_OFFERS_A_PLATFORM_CALL: SignUpDecisionModel = {
  decide: async () => "unsure",
};

type ScreenedSender = Pick<EventingCommandSender<RecordSignUpScreenedCommandData>, "send">;

type SignUpScreeningDependencies = Readonly<{
  mode: SignUpScreeningMode;
  facts: Readonly<{
    readScreeningFacts(input: { email: string }): Promise<SignUpScreeningFacts>;
  }>;
  attempts: SignUpAttemptRepository;
  model: SignUpDecisionModel;
  signals: Pick<OrganizationSignals, "reportError">;
  now: () => Instant;
  newId: () => string;
}>;

export class SignUpScreeningService {
  static create(dependencies: SignUpScreeningDependencies): SignUpScreeningService {
    return new SignUpScreeningService(dependencies);
  }

  #sender: ScreenedSender | undefined;

  private constructor(private readonly dependencies: SignUpScreeningDependencies) {}

  /** The sender arrives once the pipeline registers, after construction. */
  connect(sender: ScreenedSender): void {
    this.#sender = sender;
  }

  /** A screening that fails is reported and never refuses. */
  async screen(request: SignUpScreeningRequest): Promise<SignUpScreeningResult> {
    if (this.dependencies.mode === "off") return { outcome: "off" };
    try {
      return { outcome: "screened", screening: await this.#screen(request) };
    } catch (failure) {
      this.dependencies.signals.reportError(failure, { tags: { part: "sign-up-screening" } });
      return { outcome: "failed" };
    }
  }

  /** Records the account a door wrote after its screening; a failure is reported, not thrown. */
  async link(input: Readonly<{ screeningId: string; userId: string }>): Promise<void> {
    try {
      await this.dependencies.attempts.linkUser(input);
    } catch (failure) {
      this.dependencies.signals.reportError(failure, { tags: { part: "sign-up-screening" } });
    }
  }

  /** The daily sweep: attempts older than the retention go; answers how many. */
  async sweep(): Promise<number> {
    const before = this.dependencies.now().subtract({ milliseconds: SIGN_UP_ATTEMPT_RETENTION_MS });
    return this.dependencies.attempts.deleteCreatedBefore({ before });
  }

  /** An erased account: its attempts and every attempt for its addresses go. */
  async eraseForUser({ userId }: { userId: string }): Promise<void> {
    await this.dependencies.attempts.deleteForUser({ userId });
  }

  async #screen(request: SignUpScreeningRequest): Promise<SignUpScreening> {
    const sender = this.#sender;
    if (!sender) throw new Error("signup_screening is not registered in this process");
    const email = request.email.trim().toLowerCase();
    const now = this.dependencies.now();
    const since = now.subtract({ milliseconds: SIGN_UP_SCREENING_REUSE_MS });
    const recent = await this.dependencies.attempts.findLatestSince({ email, since });
    if (recent) return this.#verdictOf(recent);

    const facts = await this.dependencies.facts.readScreeningFacts({ email });
    const name = request.name?.trim() || null;
    const ruled = screenByRules({
      email,
      facts,
      providerFacts: request.providerFacts,
      now: now.epochMilliseconds,
    });
    const answered =
      ruled.kind === "decided"
        ? ruled
        : { decision: await this.#askModel({ email, name }), decidedBy: "model" as const };
    const decision = answerForInvitation({ decision: answered.decision, invited: facts.invited });
    const row: SignUpAttemptRow = {
      screeningId: this.dependencies.newId(),
      email,
      name,
      door: request.door,
      decision,
      decidedBy: answered.decidedBy,
      signalIds: ruled.signalIds,
      underReview: decision === "unsure",
      userId: null,
      createdAt: now,
    };
    await this.dependencies.attempts.create({ row });
    await this.#sendOrDrop({ sender, row });
    return this.#verdictOf(row);
  }

  /** A fact that cannot be sent drops its attempt, so the next sign-up screens anew. */
  async #sendOrDrop({ sender, row }: { sender: ScreenedSender; row: SignUpAttemptRow }) {
    try {
      await sender.send({
        tenantId: PLATFORM_TENANT_ID,
        screeningId: row.screeningId,
        door: row.door,
        decision: row.decision,
        decidedBy: row.decidedBy,
        signalIds: [...row.signalIds],
        underReview: row.underReview,
        occurredAt: row.createdAt.epochMilliseconds,
      });
    } catch (failure) {
      await this.dependencies.attempts.delete({ screeningId: row.screeningId }).catch((dropped) => {
        this.dependencies.signals.reportError(dropped, { tags: { part: "sign-up-screening" } });
      });
      throw failure;
    }
  }

  async #askModel({
    email,
    name,
  }: {
    email: string;
    name: string | null;
  }): Promise<SignUpScreeningDecision> {
    try {
      return await this.dependencies.model.decide({
        email: email.slice(0, SIGN_UP_MODEL_INPUT_CAP),
        name: name === null ? null : name.slice(0, SIGN_UP_MODEL_INPUT_CAP),
      });
    } catch (failure) {
      this.dependencies.signals.reportError(failure, { tags: { part: "sign-up-decision-model" } });
      return "unsure";
    }
  }

  /** Watch and, until refusals ship, enforce: everyone is let in (ADR-219 decision 7). */
  #verdictOf(row: SignUpAttemptRow): SignUpScreening {
    return {
      screeningId: row.screeningId,
      door: row.door,
      decision: row.decision,
      decidedBy: row.decidedBy,
      signalIds: row.signalIds,
      underReview: row.underReview,
      allowed: true,
    };
  }
}
