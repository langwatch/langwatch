/**
 * One screening per sign-up, at the last check before a door writes the account (ADR-223), the
 * company-name check, and the review hold they decide. Watch mode records each verdict and holds
 * or refuses nobody. Spec: specs/auth/sign-up-screening.feature
 */
import { PLATFORM_TENANT_ID } from "@langwatch/authz-contract";
import type { EventingCommandSender } from "@langwatch/eventing";
import {
  SIGN_UP_DECISION_INPUT_CAP,
  type SignUpDoor,
  type SignUpProviderFacts,
  type SignUpScreening,
  type SignUpScreeningDecider,
  type SignUpScreeningDecision,
  type SignUpScreeningMode,
  type SignUpScreeningRequest,
  type SignUpScreeningResult,
  type SignUpSignalId,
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
  companySeriesKeyOf,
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
/** How long an attempt's address and name are kept (ADR-223 constants). */
export const SIGN_UP_ATTEMPT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
/** How many accepted accounts the process remembers: staff's Accept never reopens. */
export const SIGN_UP_REVIEW_SETTLED_CACHE_SIZE = 10_000;
/** Asked past the hard rules when its switch is on; it never throws, and a failure is no answer. */
export type SignUpDecisionModel = Pick<SignUpDecisionModelService, "decide">;

/** What the layers answered, and the model's own answer when it was asked. */
type Answered = Readonly<{
  decision: SignUpScreeningDecision;
  decidedBy: SignUpScreeningDecider;
  model: SignUpModelAnswer | null;
}>;

type ScreenedSender = Pick<EventingCommandSender<RecordSignUpScreenedCommandData>, "send">;

/** What one screening is asked, whichever door it came through. */
type ScreeningRequest = Readonly<{
  email: string;
  name?: string | null;
  door: SignUpDoor;
  providerFacts?: SignUpProviderFacts;
  /** A paying organization's member, or an account staff accepted: never held, verdict kept. */
  exempt?: boolean;
  /** The company created or renamed, on the `company` door. */
  companyName?: string;
  /** The account, where it exists before the screening (`existing`, `company`). */
  userId?: string;
}>;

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
  /** `SIGN_UP_COMPANY_SERIES_*`: the window company names are counted over, and how many. */
  companySeries: Readonly<{ windowHours: number; minMatches: number }>;
  signals: Pick<OrganizationSignals, "reportError">;
  now: () => Instant;
  newId: () => string;
}>;

export class SignUpScreeningService {
  static create(dependencies: SignUpScreeningDependencies): SignUpScreeningService {
    return new SignUpScreeningService(dependencies);
  }

  #sender: ScreenedSender | undefined;
  /** Accounts staff accepted: never held again, so their review is not re-read. */
  readonly #accepted = new Set<string>();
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
      if (!attempt) return;
      try {
        await this.#recordReview({ userId: input.userId, screening: attempt });
      } finally {
        await this.#eraseIfErased({ userId: input.userId, email: attempt.email });
      }
    } catch (failure) {
      this.dependencies.signals.reportError(failure, { tags: { part: "sign-up-screening" } });
    }
  }

  /**
   * Whether the doors that spend, mint a credential or send to a URL hold this account: only in
   * enforce. An account with no review is screened now, in watch too. Only an accepted account is
   * remembered, as a later company check can hold any other; a failure holds nobody.
   */
  async isUnderReview({ userId }: { userId: string }): Promise<boolean> {
    if (this.dependencies.mode === "off" || this.#accepted.has(userId)) return false;
    try {
      const review =
        (await this.dependencies.reviews.find({ userId })) ??
        (await this.#screenExistingOnce({ userId }));
      if (review?.settledAt) this.#remember({ userId });
      return this.dependencies.mode === "enforce" && review?.underReview === true;
    } catch (failure) {
      this.dependencies.signals.reportError(failure, { tags: { part: "sign-up-review-hold" } });
      return false;
    }
  }

  /**
   * The company-name check (ADR-223 decision 8): a company its founder creates or renames is
   * screened on the `company` door, and a flagged one puts the founder's account under review,
   * unless staff accepted it. A failure is reported and never stops the company.
   */
  async screenCompany({
    userId,
    companyName,
  }: {
    userId: string;
    companyName: string;
  }): Promise<void> {
    if (this.dependencies.mode === "off") return;
    try {
      const account = await this.dependencies.users.findById({ id: userId });
      if (!account?.email) return;
      // Decided first, so the attempt, the fact, the card and the hold all agree.
      const exempt =
        (await this.#wasAccepted({ userId })) || (await this.#holdsPaidMembership({ userId }));
      const screening = await this.#screen({
        email: account.email,
        name: account.name,
        door: "company",
        companyName,
        userId,
        exempt,
      });
      try {
        const review = await this.#recordReview({ userId, screening, exempt });
        if (screening.underReview && !review.underReview) {
          await this.dependencies.reviews.holdForReview({
            userId,
            screeningId: screening.screeningId,
            decision: screening.decision,
          });
        }
      } finally {
        await this.#eraseIfErased({ userId, email: account.email });
      }
    } catch (failure) {
      this.dependencies.signals.reportError(failure, { tags: { part: "sign-up-company-check" } });
    }
  }

  /** Whether staff accepted the account; a failed read is reported and counts as not accepted. */
  async #wasAccepted({ userId }: { userId: string }): Promise<boolean> {
    const review = await this.dependencies.reviews.find({ userId }).catch((failure: unknown) => {
      this.dependencies.signals.reportError(failure, { tags: { part: "sign-up-company-check" } });
      return null;
    });
    return review?.settledAt != null;
  }

  /** Bounded: past the cap the oldest goes, and its next gated call reads the store again. */
  #remember({ userId }: { userId: string }): void {
    this.#accepted.add(userId);
    if (this.#accepted.size <= SIGN_UP_REVIEW_SETTLED_CACHE_SIZE) return;
    const oldest = this.#accepted.values().next().value;
    if (oldest !== undefined) this.#accepted.delete(oldest);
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
      userId,
      exempt,
    });
    try {
      // A new attempt is written linked; one reused from the sign-up door is linked here.
      await this.dependencies.attempts.linkUser({ screeningId: screening.screeningId, userId });
      return await this.#recordReview({ userId, screening, exempt });
    } finally {
      await this.#eraseIfErased({ userId, email: account.email });
    }
  }

  /**
   * Erasure may land while the model is asked or before a door links its screening, so what was
   * written goes too: every attempt for the address, linked or not, then the account's own.
   */
  async #eraseIfErased({ userId, email }: { userId: string; email: string }) {
    if (await this.dependencies.users.findById({ id: userId })) return;
    try {
      await this.dependencies.attempts.deleteForEmail({ email: addressOf(email) });
    } finally {
      await this.eraseForUser({ userId });
    }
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

  async #screen(request: ScreeningRequest): Promise<SignUpScreening> {
    const sender = this.#sender;
    if (!sender) throw new Error("signup_screening is not registered in this process");
    const email = addressOf(request.email);
    const now = this.dependencies.now();
    const recent = await this.#reusable({ door: request.door, email, now });
    if (recent) return this.#verdictOf(recent);

    const facts = await this.dependencies.facts.readScreeningFacts({ email });
    const name = request.name?.trim() || null;
    const companyName = request.companyName?.trim().slice(0, SIGN_UP_DECISION_INPUT_CAP) || null;
    const series = companyName ? companySeriesKeyOf({ companyName }) : undefined;
    const companySeriesKey = series?.kind === "key" ? series.key : null;
    const answered = await this.#layers({
      request,
      email,
      name,
      companyName,
      companySeriesKey,
      facts,
      now,
    });
    const decision = answerForInvitation({ decision: answered.decision, invited: facts.invited });
    // An account that exists already cannot be refused, only held: a refusal waits on review.
    const accountExists = request.door === "existing" || request.door === "company";
    const row: SignUpAttemptRow = {
      screeningId: this.dependencies.newId(),
      email,
      name,
      door: request.door,
      decision,
      decidedBy: answered.decidedBy,
      signalIds: answered.signalIds,
      underReview:
        !request.exempt && (decision === "unsure" || (accountExists && decision === "refuse")),
      userId: request.userId ?? null,
      ...(companyName ? { companyName } : {}),
      ...(companySeriesKey ? { companySeriesKey } : {}),
      createdAt: now,
    };
    await this.dependencies.attempts.create({ row });
    await this.#sendOrDrop({ sender, row, model: answered.model });
    return this.#verdictOf(row);
  }

  /** A sign-up screened inside the reuse window answers again; a company is always screened. */
  async #reusable({
    door,
    email,
    now,
  }: {
    door: SignUpDoor;
    email: string;
    now: Instant;
  }): Promise<SignUpAttemptRow | null> {
    if (door === "company") return null;
    const since = now.subtract({ milliseconds: SIGN_UP_SCREENING_REUSE_MS });
    return this.dependencies.attempts.findLatestSince({ email, since });
  }

  /** The let-in list and the hard rules, the company-name series, then the score or the model. */
  async #layers({
    request,
    email,
    name,
    companyName,
    companySeriesKey,
    facts,
    now,
  }: {
    request: ScreeningRequest;
    email: string;
    name: string | null;
    companyName: string | null;
    companySeriesKey: string | null;
    facts: SignUpScreeningFacts;
    now: Instant;
  }): Promise<Answered & Readonly<{ signalIds: SignUpSignalId[] }>> {
    const ruled = screenByRules({
      email,
      facts,
      providerFacts: request.providerFacts,
      now: now.epochMilliseconds,
    });
    if (ruled.kind === "decided") return { ...ruled, model: null };
    if (
      companySeriesKey &&
      (await this.#seriesOf({ seriesKey: companySeriesKey, userId: request.userId ?? null, now }))
    ) {
      const signalIds: SignUpSignalId[] = [...ruled.signalIds, "company_name_series"];
      return { decision: "unsure", decidedBy: "series", signalIds, model: null };
    }
    const answered = await this.#decide({
      scored: ruled.decision,
      question: { door: request.door, email, name, companyName },
    });
    return { ...answered, signalIds: ruled.signalIds };
  }

  /** Whether enough other founders' company names in the window differ only by their number. */
  async #seriesOf({
    seriesKey,
    userId,
    now,
  }: {
    seriesKey: string;
    userId: string | null;
    now: Instant;
  }): Promise<boolean> {
    const { windowHours, minMatches } = this.dependencies.companySeries;
    const lookAlikes = await this.dependencies.attempts.findCompanySeriesNames({
      seriesKey,
      since: now.subtract({ hours: windowHours }),
      before: now,
      excludingUserId: userId,
      limit: minMatches,
    });
    return lookAlikes.length >= minMatches;
  }

  /**
   * Past the hard rules: off, the score's bands decide; watch asks the model and records its
   * answer while the bands decide; enforce lets the answer decide, and no answer is unsure.
   */
  async #decide({
    scored,
    question,
  }: {
    scored: SignUpScreeningDecision;
    question: Parameters<SignUpDecisionModel["decide"]>[0];
  }): Promise<Answered> {
    const { modelMode } = this.dependencies;
    if (modelMode === "off") return { decision: scored, decidedBy: "score", model: null };
    const model = await this.dependencies.model.decide(question);
    if (modelMode === "watch") return { decision: scored, decidedBy: "score", model };
    return {
      decision: model.outcome === "answered" ? model.answer : "unsure",
      decidedBy: "model",
      model,
    };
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
        ...(model?.outcome === "answered"
          ? { modelAnswer: model.answer, modelRefuseProbability: model.refuseProbability }
          : {}),
        ...(model?.outcome === "no_answer" ? { modelReason: model.reason } : {}),
      });
    } catch (failure) {
      await this.dependencies.attempts.delete({ screeningId: row.screeningId }).catch((dropped) => {
        this.dependencies.signals.reportError(dropped, { tags: { part: "sign-up-screening" } });
      });
      throw failure;
    }
  }

  /** Watch and, until refusals ship, enforce: everyone is let in (ADR-223 decision 7). */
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

/** An address as attempts are stored and erased by: trimmed and lowercased. */
function addressOf(email: string): string {
  return email.trim().toLowerCase();
}
