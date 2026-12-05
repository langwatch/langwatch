/**
 * One screening per sign-up, at the last check before a door writes the account (ADR-219), and
 * the review hold it decides. Watch mode records each verdict and holds or refuses nobody.
 * Spec: specs/auth/sign-up-screening.feature
 */
import { PLATFORM_TENANT_ID } from "@langwatch/authz-contract";
import type { EventingCommandSender } from "@langwatch/eventing";
import type {
  SignUpDoor,
  SignUpScreening,
  SignUpScreeningDecider,
  SignUpScreeningDecision,
  SignUpScreeningMode,
  SignUpScreeningRequest,
  SignUpScreeningResult,
  SignUpSignalId,
} from "@langwatch/organization-contract";
import type { Instant } from "@langwatch/time";

import type { RecordSignUpScreenedCommandData } from "../eventing/sign-up-screening.events.ts";
import type {
  SignUpAttemptRepository,
  SignUpAttemptRow,
} from "../repositories/sign-up-attempt.repository.ts";
import type {
  SignUpReviewRepository,
  SignUpReviewRow,
} from "../repositories/sign-up-review.repository.ts";
import {
  answerForInvitation,
  screenByRules,
  type SignUpScreeningFacts,
} from "../rules/sign-up-screening.rules.ts";
import type { OrganizationSignals } from "./organization-signals.service.ts";
import type {
  SignUpDecisionModelService,
  SignUpModelAnswer,
} from "./sign-up-decision-model.service.ts";

/** A repeat screening of one address inside this window returns the first verdict. */
export const SIGN_UP_SCREENING_REUSE_MS = 30 * 60 * 1000;
/** How long an attempt's address and name are kept (ADR-219 constants). */
export const SIGN_UP_ATTEMPT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
/** How many accounts the process remembers as never held again: a settled review never reopens. */
export const SIGN_UP_REVIEW_SETTLED_CACHE_SIZE = 10_000;
/** Layer 4: asked only between the score's bands; it never throws, and a failure is no answer. */
export type SignUpDecisionModel = Pick<SignUpDecisionModelService, "decide">;

/** What layers 1 to 4 answered, and the model's own answer when it was asked. */
type Answered = Readonly<{
  decision: SignUpScreeningDecision;
  decidedBy: SignUpScreeningDecider;
  model: SignUpModelAnswer | null;
}>;

type ScreenedSender = Pick<EventingCommandSender<RecordSignUpScreenedCommandData>, "send">;

type SignUpScreeningDependencies = Readonly<{
  mode: SignUpScreeningMode;
  /** `SIGN_UP_SCREENING_MODEL`: `watch` asks and records, `enforce` lets the answer decide. */
  modelMode: SignUpScreeningMode;
  facts: Readonly<{
    readScreeningFacts(input: { email: string }): Promise<SignUpScreeningFacts>;
  }>;
  attempts: SignUpAttemptRepository;
  reviews: SignUpReviewRepository;
  /** The address and name of an account made before screening, read at its first gated door. */
  users: Readonly<{
    findById(input: { id: string }): Promise<Readonly<{
      email: string | null;
      name: string | null;
    }> | null>;
  }>;
  /**
   * An existing account that belongs to an organization on a paid plan is screened for the record
   * but never held: the hold is for free accounts, not a paying customer's traffic.
   */
  memberships: Readonly<{
    findMembershipStates(input: {
      userId: string;
    }): Promise<readonly Readonly<{ organizationId: string; disabled: boolean }>[]>;
  }>;
  plans: Readonly<{
    getActivePlan(input: { organizationId: string }): Promise<Readonly<{ free: boolean }>>;
  }>;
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
  /** Accounts settled or never waiting: never held again, so their review is not re-read. */
  readonly #settled = new Set<string>();
  /** First-door screenings running in this process, so requests arriving together share one. */
  readonly #screening = new Map<string, Promise<SignUpReviewRow | null>>();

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

  /**
   * Records the account a door wrote after its screening, and whether that account waits on
   * review; a failure is reported, not thrown.
   */
  async link(input: Readonly<{ screeningId: string; userId: string }>): Promise<void> {
    try {
      await this.dependencies.attempts.linkUser(input);
      const attempt = await this.dependencies.attempts.findById({ screeningId: input.screeningId });
      if (attempt) await this.#recordReview({ userId: input.userId, screening: attempt });
    } catch (failure) {
      this.dependencies.signals.reportError(failure, { tags: { part: "sign-up-screening" } });
    }
  }

  /**
   * Whether the doors that spend, mint a credential or send to a URL hold this account: only in
   * enforce. An account with no review is screened now, in watch too, so watch data covers it.
   * A failed read or screening is reported and holds nobody.
   */
  async isUnderReview({ userId }: { userId: string }): Promise<boolean> {
    if (this.dependencies.mode === "off" || this.#settled.has(userId)) return false;
    try {
      const review =
        (await this.dependencies.reviews.find({ userId })) ??
        (await this.#screenExistingOnce({ userId }));
      if (review?.underReview !== true) this.#remember({ userId });
      return this.dependencies.mode === "enforce" && review?.underReview === true;
    } catch (failure) {
      this.dependencies.signals.reportError(failure, { tags: { part: "sign-up-review-hold" } });
      return false;
    }
  }

  /** Bounded: past the cap the oldest goes, and its next gated call reads the store again. */
  #remember({ userId }: { userId: string }): void {
    this.#settled.add(userId);
    if (this.#settled.size <= SIGN_UP_REVIEW_SETTLED_CACHE_SIZE) return;
    const oldest = this.#settled.values().next().value;
    if (oldest !== undefined) this.#settled.delete(oldest);
  }

  /** The daily sweep: attempts older than the retention go; answers how many. */
  async sweep(): Promise<number> {
    const before = this.dependencies.now().subtract({ milliseconds: SIGN_UP_ATTEMPT_RETENTION_MS });
    return this.dependencies.attempts.deleteCreatedBefore({ before });
  }

  /** An erased account: its attempts and every attempt for its addresses go. */
  async eraseForUser({ userId }: { userId: string }): Promise<void> {
    await this.dependencies.attempts.deleteForUser({ userId });
    await this.dependencies.reviews.deleteForUser({ userId });
  }

  #screenExistingOnce({ userId }: { userId: string }): Promise<SignUpReviewRow | null> {
    const running = this.#screening.get(userId);
    if (running) return running;
    const started = this.#screenExisting({ userId }).finally(() => this.#screening.delete(userId));
    this.#screening.set(userId, started);
    return started;
  }

  /** An account made before screening, screened with the same layers at its first gated door. */
  async #screenExisting({ userId }: { userId: string }): Promise<SignUpReviewRow | null> {
    const account = await this.dependencies.users.findById({ id: userId });
    if (!account?.email) return null;
    // Decided first, so the attempt, the fact, the card and the hold all agree.
    const exempt = await this.#holdsPaidMembership({ userId });
    const screening = await this.#screen({
      email: account.email,
      name: account.name,
      door: "existing",
      exempt,
    });
    await this.dependencies.attempts.linkUser({ screeningId: screening.screeningId, userId });
    return this.#recordReview({ userId, screening, exempt });
  }

  async #holdsPaidMembership({ userId }: { userId: string }): Promise<boolean> {
    const memberships = await this.dependencies.memberships.findMembershipStates({ userId });
    for (const { organizationId, disabled } of memberships) {
      if (disabled) continue;
      if (!(await this.dependencies.plans.getActivePlan({ organizationId })).free) return true;
    }
    return false;
  }

  /**
   * The account's review, the first screening linked to it winning: unsure waits on review, and
   * so does a refusal that still got in (watch mode, or until refusals are enforced).
   */
  async #recordReview({
    userId,
    screening,
    exempt = false,
  }: {
    userId: string;
    screening: Pick<SignUpScreening, "screeningId" | "decision" | "underReview">;
    /** A paying organization's member: the verdict is kept, the account is never held. */
    exempt?: boolean;
  }): Promise<SignUpReviewRow> {
    const row: SignUpReviewRow = {
      userId,
      screeningId: screening.screeningId,
      decision: screening.decision,
      underReview: !exempt && (screening.underReview || screening.decision === "refuse"),
      settledAt: null,
      createdAt: this.dependencies.now(),
    };
    await this.dependencies.reviews.recordIfAbsent({ row });
    return (await this.dependencies.reviews.find({ userId })) ?? row;
  }

  async #screen(
    request: Omit<SignUpScreeningRequest, "door"> & { door: SignUpDoor; exempt?: boolean },
  ): Promise<SignUpScreening> {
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
    const answered: Answered =
      ruled.kind === "decided"
        ? { ...ruled, model: null }
        : await this.#betweenBands({
            email,
            name,
            door: request.door,
            signalIds: ruled.signalIds,
          });
    const decision = answerForInvitation({ decision: answered.decision, invited: facts.invited });
    const row: SignUpAttemptRow = {
      screeningId: this.dependencies.newId(),
      email,
      name,
      door: request.door,
      decision,
      decidedBy: answered.decidedBy,
      signalIds: ruled.signalIds,
      // An existing account cannot be refused, only held: a refusal waits on review instead.
      underReview:
        !request.exempt &&
        (decision === "unsure" || (request.door === "existing" && decision === "refuse")),
      userId: null,
      createdAt: now,
    };
    await this.dependencies.attempts.create({ row });
    await this.#sendOrDrop({ sender, row, model: answered.model });
    return this.#verdictOf(row);
  }

  /** Layer 4: off, the score's unsure stands; watch asks and records; enforce lets it decide. */
  async #betweenBands(input: {
    email: string;
    name: string | null;
    door: SignUpDoor;
    signalIds: readonly SignUpSignalId[];
  }): Promise<Answered> {
    const { modelMode } = this.dependencies;
    if (modelMode === "off") return { decision: "unsure", decidedBy: "score", model: null };
    const model = await this.dependencies.model.decide(input);
    return modelMode === "enforce"
      ? { decision: model.answer ?? "unsure", decidedBy: "model", model }
      : { decision: "unsure", decidedBy: "score", model };
  }

  /** A fact that cannot be sent drops its attempt, so the next sign-up screens anew. */
  async #sendOrDrop({
    sender,
    row,
    model,
  }: {
    sender: ScreenedSender;
    row: SignUpAttemptRow;
    model: SignUpModelAnswer | null;
  }) {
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
        ...(model?.answer ? { modelAnswer: model.answer } : {}),
        ...(model ? { modelReason: model.reason } : {}),
      });
    } catch (failure) {
      await this.dependencies.attempts.delete({ screeningId: row.screeningId }).catch((dropped) => {
        this.dependencies.signals.reportError(dropped, { tags: { part: "sign-up-screening" } });
      });
      throw failure;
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
