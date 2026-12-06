/**
 * One screening per sign-up, at the last check before a door writes the account (ADR-223), the
 * company-name check, and the review row they write; `SignUpReviewHoldService` answers the hold.
 * Watch records each verdict, holds and refuses nobody. Spec: specs/auth/sign-up-screening.feature
 */
import { PLATFORM_TENANT_ID } from "@langwatch/authz-contract";
import type { EventingCommandSender } from "@langwatch/eventing";
import {
  SIGN_UP_DECISION_INPUT_CAP,
  type SignUpDoor,
  type SignUpProviderFacts,
  type SignUpScreening,
  type SignUpScreeningMode,
  type SignUpScreeningRequest,
  type SignUpScreeningResult,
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
  foldedCompanyNameOf,
  type SignUpScreeningFacts,
} from "../rules/sign-up-screening.rules.ts";
import type { OrganizationSignals } from "./organization-signals.service.ts";
import type { SignUpModelAnswer } from "./sign-up-decision-model.service.ts";
import {
  type SignUpDecisionModel,
  type SignUpScreeningAnswer,
  SignUpScreeningLayersService,
} from "./sign-up-screening-layers.service.ts";

/** A repeat screening of one address, or one founder's company name, returns the first verdict. */
export const SIGN_UP_SCREENING_REUSE_MS = 30 * 60 * 1000;
/** How long an attempt's address and name are kept (ADR-223 constants). */
export const SIGN_UP_ATTEMPT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
type ScreenedSender = Pick<EventingCommandSender<RecordSignUpScreenedCommandData>, "send">;

/** What one screening is asked, whichever door it came through. */
type ScreeningRequest = Readonly<{
  email: string;
  name?: string | null;
  door: SignUpDoor;
  providerFacts?: SignUpProviderFacts;
  /** A paying organization's member, or an account staff accepted: never held, nor asked about. */
  exempt?: boolean;
  /** Read again just before the attempt is written, so an accept landing meanwhile is seen. */
  stillExempt?: () => Promise<boolean>;
  /** The company created or renamed, on the `company` door. */
  companyName?: string;
  /** The account, where it exists before the screening (`existing`, `company`). */
  userId?: string;
}>;

/** An existing account's screening: the review it wrote, or none for an account with no address. */
export type ExistingAccountScreening =
  | Readonly<{ kind: "reviewed"; review: SignUpReviewRow }>
  | Readonly<{ kind: "no_address" }>;

/** A verdict, and whether its account was exempt when it was written. */
/** `reused`: an attempt from the last 30 minutes answered, perhaps written in another mode. */
type Screened = Readonly<{ verdict: SignUpScreening; exempt: boolean; reused: boolean }>;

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
    findMemberUserIds(input: { organizationId: string }): Promise<string[]>;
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
    return new SignUpScreeningService(
      dependencies,
      SignUpScreeningLayersService.create(dependencies),
    );
  }

  #sender: ScreenedSender | undefined;
  /** First-door screenings running in this process, so requests arriving together share one. */
  readonly #screening = new Map<string, Promise<ExistingAccountScreening>>();

  private constructor(
    private readonly dependencies: SignUpScreeningDependencies,
    private readonly layers: SignUpScreeningLayersService,
  ) {}

  /** The sender arrives once the pipeline registers, after construction. */
  connect(sender: ScreenedSender): void {
    this.#sender = sender;
  }

  /** A screening that fails is reported and never refuses. */
  async screen(request: SignUpScreeningRequest): Promise<SignUpScreeningResult> {
    if (this.dependencies.mode === "off") return { outcome: "off" };
    try {
      return { outcome: "screened", screening: (await this.#screen(request)).verdict };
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
   * The company-name check (ADR-223 decision 8): a company its founder creates or renames is
   * screened on the `company` door, and in enforce a flagged one puts the founder's account under
   * review, unless staff accepted it. A failure is reported and never stops the company.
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
      // Decided first, so an exempt founder is never sent to the model; an accept is read again
      // before writing, so the attempt, the fact, the card and the hold all agree.
      const exempt =
        (await this.#wasAccepted({ userId })) || (await this.holdsPaidMembership({ userId }));
      const {
        verdict,
        exempt: exemptAtWrite,
        reused,
      } = await this.#screen({
        email: account.email,
        name: account.name,
        door: "company",
        companyName,
        userId,
        exempt,
        stillExempt: () => this.#wasAccepted({ userId }),
      });
      try {
        const review = await this.#recordReview({
          userId,
          screening: verdict,
          exempt: exemptAtWrite,
        });
        // A reused attempt may be a watch verdict, which never holds once enforce is on.
        const holds = this.dependencies.mode === "enforce" && !reused && verdict.underReview;
        if (holds && !review.underReview) {
          await this.dependencies.reviews.holdForReview({
            userId,
            screeningId: verdict.screeningId,
            decision: verdict.decision,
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

  /** An account with no review, screened once per process however many requests arrive together. */
  screenExisting({ userId }: { userId: string }): Promise<ExistingAccountScreening> {
    const running = this.#screening.get(userId);
    if (running) return running;
    const started = this.#screenExisting({ userId }).finally(() => this.#screening.delete(userId));
    this.#screening.set(userId, started);
    return started;
  }

  /** An account made before screening, screened with the same layers at its first gated door. */
  async #screenExisting({ userId }: { userId: string }): Promise<ExistingAccountScreening> {
    const account = await this.dependencies.users.findById({ id: userId });
    if (!account?.email) return { kind: "no_address" };
    // Decided first: a paying member is never sent to the model, and the attempt, the fact, the
    // card and the hold all agree.
    const exempt = await this.holdsPaidMembership({ userId });
    const { verdict: screening } = await this.#screen({
      email: account.email,
      name: account.name,
      door: "existing",
      userId,
      exempt,
    });
    try {
      // A new attempt is written linked; one reused from the sign-up door is linked here.
      await this.dependencies.attempts.linkUser({ screeningId: screening.screeningId, userId });
      return { kind: "reviewed", review: await this.#recordReview({ userId, screening, exempt }) };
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

  /** Whether an enabled seat in an organization on a paid plan exempts the account. */
  async holdsPaidMembership({ userId }: { userId: string }): Promise<boolean> {
    const memberships = await this.dependencies.memberships.findMembershipStates({ userId });
    for (const { organizationId, disabled } of memberships) {
      if (disabled) continue;
      if (!(await this.dependencies.plans.getActivePlan({ organizationId })).free) return true;
    }
    return false;
  }

  /**
   * The account's review, the first screening linked to it winning: in enforce, unsure waits on
   * review, and so does a refusal that still got in. Watch writes no hold, so a verdict it
   * recorded never holds once enforce is on: the attempt and the fact keep "would be held".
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
      underReview:
        this.dependencies.mode === "enforce" &&
        !exempt &&
        (screening.underReview || screening.decision === "refuse"),
      settledAt: null,
      createdAt: this.dependencies.now(),
    };
    await this.dependencies.reviews.recordIfAbsent({ row });
    return (await this.dependencies.reviews.find({ userId })) ?? row;
  }

  async #screen(request: ScreeningRequest): Promise<Screened> {
    const sender = this.#sender;
    if (!sender) throw new Error("signup_screening is not registered in this process");
    const email = addressOf(request.email);
    const now = this.dependencies.now();
    const companyName = request.companyName?.trim().slice(0, SIGN_UP_DECISION_INPUT_CAP) || null;
    const foldedName = companyName ? foldedCompanyNameOf({ companyName }) : "";
    const userId = request.userId ?? null;
    const recent = await this.#reusable({ door: request.door, email, userId, foldedName, now });
    if (recent) {
      return { verdict: this.#verdictOf(recent), exempt: request.exempt === true, reused: true };
    }

    const facts = await this.dependencies.facts.readScreeningFacts({ email });
    const name = request.name?.trim() || null;
    const keyed = companyName ? companySeriesKeyOf({ companyName }) : undefined;
    const series = keyed?.kind === "key" ? keyed : null;
    const answered = await this.layers.answer({
      door: request.door,
      email,
      name,
      companyName,
      series,
      providerFacts: request.providerFacts,
      userId,
      facts,
      now,
      exempt: request.exempt === true,
    });
    const exempt = request.exempt === true || (await request.stillExempt?.()) === true;
    const row = attemptOf({
      screeningId: this.dependencies.newId(),
      door: request.door,
      email,
      name,
      userId,
      company: { companyName, seriesKey: series?.key ?? null, foldedName },
      answered,
      invited: facts.invited,
      exempt,
      now,
    });
    await this.dependencies.attempts.create({ row });
    await this.#sendOrDrop({ sender, row, model: answered.model });
    return { verdict: this.#verdictOf(row), exempt, reused: false };
  }

  /**
   * Inside the reuse window a sign-up answers again for its address, and a company for its
   * founder and folded name, so renaming back and forth adds no attempt, fact or model call.
   */
  async #reusable({
    door,
    email,
    userId,
    foldedName,
    now,
  }: {
    door: SignUpDoor;
    email: string;
    userId: string | null;
    foldedName: string;
    now: Instant;
  }): Promise<SignUpAttemptRow | undefined> {
    const since = now.subtract({ milliseconds: SIGN_UP_SCREENING_REUSE_MS });
    if (door !== "company") {
      return (await this.dependencies.attempts.findLatestSince({ email, since })) ?? undefined;
    }
    if (!userId || !foldedName) return undefined;
    const [recent] = await this.dependencies.attempts.findCompanyScreeningsSince({
      userId,
      foldedName,
      since,
      limit: 1,
    });
    return recent;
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
        ...(model?.prompt
          ? { promptHandle: model.prompt.handle, promptVersion: model.prompt.version }
          : {}),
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

/**
 * The attempt a screening stores: an invited address's refusal softened, and an account that exists
 * already held on a refusal, never refused, as a refusal waits on review.
 */
function attemptOf({
  screeningId,
  door,
  email,
  name,
  userId,
  company,
  answered,
  invited,
  exempt,
  now,
}: {
  screeningId: string;
  door: SignUpDoor;
  email: string;
  name: string | null;
  userId: string | null;
  company: Readonly<{ companyName: string | null; seriesKey: string | null; foldedName: string }>;
  answered: SignUpScreeningAnswer;
  invited: boolean;
  exempt: boolean;
  now: Instant;
}): SignUpAttemptRow {
  const decision = answerForInvitation({ decision: answered.decision, invited });
  const runnerDecision =
    answered.runnerDecision && answerForInvitation({ decision: answered.runnerDecision, invited });
  const accountExists = door === "existing" || door === "company";
  return {
    screeningId,
    email,
    name,
    door,
    decision,
    decidedBy: answered.decidedBy,
    signalIds: answered.signalIds,
    underReview: !exempt && (decision === "unsure" || (accountExists && decision === "refuse")),
    userId,
    ...(company.companyName ? { companyName: company.companyName } : {}),
    ...(company.seriesKey ? { companySeriesKey: company.seriesKey } : {}),
    ...(company.foldedName ? { companyFoldedName: company.foldedName } : {}),
    ...(runnerDecision ? { runnerDecision } : {}),
    createdAt: now,
  };
}

/** An address as attempts are stored and erased by: trimmed and lowercased. */
function addressOf(email: string): string {
  return email.trim().toLowerCase();
}
