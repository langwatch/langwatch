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
import { addressOf, attemptOf } from "../rules/sign-up-attempt.rules.ts";
import {
  companySeriesKeyOf,
  foldedCompanyNameOf,
  isHeldForMissingAnswer,
  reviewRowOf,
  refusalIsEnforced,
  type SignUpScreeningFacts,
} from "../rules/sign-up-screening.rules.ts";
import type { OrganizationSignals } from "./organization-signals.service.ts";
import type { SignUpModelAnswer } from "./sign-up-decision-model.service.ts";
import type { SignUpReviewService } from "./sign-up-review.service.ts";
import {
  type SignUpDecisionModel,
  SignUpScreeningLayersService,
} from "./sign-up-screening-layers.service.ts";

/** A repeat screening of one address, or one founder's company name, returns the first verdict. */
export const SIGN_UP_SCREENING_REUSE_MS = 30 * 60 * 1000;
/** How long an attempt's address and name are kept (ADR-223 constants). */
export const SIGN_UP_ATTEMPT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
/** What a caller keeps beside a new screening before its fact is published. */
type ScreenHooks = Readonly<{
  beforePublish?: (screening: { screeningId: string; email: string }) => Promise<void>;
}>;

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

/** What a screening is reused by: a sign-up's address, or a founder's company name. */
type ReuseKey = Readonly<{
  door: SignUpDoor;
  email: string;
  userId: string | null;
  foldedName: string;
  /** A paying member: a hold for a missing answer no longer binds the account. */
  exempt: boolean;
  now: Instant;
}>;

/** A verdict, and whether its account was exempt when it was written. */
/** `reused`: a recent attempt answered, perhaps written in watch (never a hold then). */
type Screened = Readonly<{ verdict: SignUpScreening; exempt: boolean; reused: boolean }>;

type SignUpScreeningDependencies = Readonly<{
  mode: SignUpScreeningMode;
  isSaas: boolean;
  /** `SIGN_UP_SCREENING_MODEL`: `watch` asks and records, `enforce` lets the answer decide. */
  modelMode: SignUpScreeningMode;
  facts: Readonly<{
    readScreeningFacts(input: { email: string }): Promise<SignUpScreeningFacts>;
  }>;
  attempts: SignUpAttemptRepository;
  reviews: SignUpReviewRepository;
  /** Accepts the unlinked attempt a newer screening frees: every release replays to nurturing. */
  addressHolds: Pick<SignUpReviewService, "acceptFreedAddressHold">;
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

  /** A screening that fails is reported and never refuses; enforce refuses a refusal. */
  async screen(
    request: SignUpScreeningRequest,
    hooks: ScreenHooks = {},
  ): Promise<SignUpScreeningResult> {
    if (this.dependencies.mode === "off") return { outcome: "off" };
    try {
      return { outcome: "screened", screening: (await this.#screen(request, hooks)).verdict };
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
        await this.#recordReview(this.#reviewOf({ userId: input.userId, screening: attempt }));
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
      // Decided first, so an exempt founder is never sent to the model; an accept or a paid seat
      // is read again before writing, so the attempt, the fact, the card and the hold all agree.
      const exempt =
        (await this.#wasAccepted({ userId })) || (await this.holdsPaidMembership({ userId }));
      if (!exempt) await this.#keepMissingAnswerHold({ userId, email: account.email });
      const screened = await this.#screen({
        email: account.email,
        name: account.name,
        door: "company",
        companyName,
        userId,
        exempt,
        stillExempt: async () =>
          (await this.#wasAccepted({ userId })) || (await this.holdsPaidMembership({ userId })),
      });
      const { verdict, reused, exempt: atWrite } = screened;
      try {
        const row = this.#reviewOf({ userId, screening: verdict, exempt: atWrite });
        await this.#freeAddressHold({ row, reused });
        const review = await this.#recordReview(row);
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

  /** A founder whose hold was never linked gets its review first, so the company cannot end it. */
  async #keepMissingAnswerHold({ userId, email }: { userId: string; email: string }) {
    if (this.dependencies.mode !== "enforce") return;
    if (await this.dependencies.reviews.find({ userId })) return;
    const now = this.dependencies.now();
    const held = await this.#openMissingAnswerHold({ email: addressOf(email), userId, now });
    if (held) await this.screenExisting({ userId });
  }

  /**
   * Whether staff accepted the account. A failed read throws, so the check stops before anything
   * is written: a refusal may switch the account off, and an accepted one never is.
   */
  async #wasAccepted({ userId }: { userId: string }): Promise<boolean> {
    return (await this.dependencies.reviews.find({ userId }))?.settledAt != null;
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
    const { verdict: screening, reused } = await this.#screen({
      email: account.email,
      name: account.name,
      door: "existing",
      userId,
      exempt,
    });
    try {
      // A new attempt is written linked; one reused from the sign-up door is linked here.
      await this.dependencies.attempts.linkUser({ screeningId: screening.screeningId, userId });
      const row = this.#reviewOf({ userId, screening, exempt });
      await this.#freeAddressHold({ row, reused });
      return { kind: "reviewed", review: await this.#recordReview(row) };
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

  #reviewOf(input: Omit<Parameters<typeof reviewRowOf>[0], "mode" | "createdAt">) {
    return reviewRowOf({
      ...input,
      mode: this.dependencies.mode,
      createdAt: this.dependencies.now(),
    });
  }

  /** Writes the review unless one exists: the first screening linked to the account wins. */
  async #recordReview(row: SignUpReviewRow): Promise<SignUpReviewRow> {
    await this.dependencies.reviews.recordIfAbsent({ row });
    return (await this.dependencies.reviews.find({ userId: row.userId })) ?? row;
  }

  /**
   * Before a review that holds nobody is written: an account its address held through an unlinked
   * attempt is freed by it, so that attempt is accepted first, as every release is. A paid seat's
   * exempt review frees it too, so it is accepted the same way, even when it reuses that attempt.
   */
  async #freeAddressHold({ row, reused }: { row: SignUpReviewRow; reused: boolean }) {
    if (this.dependencies.mode !== "enforce" || row.underReview) return;
    await this.dependencies.addressHolds.acceptFreedAddressHold({
      userId: row.userId,
      freedBy: row.screeningId,
      reused,
    });
  }

  async #screen(request: ScreeningRequest, hooks: ScreenHooks = {}): Promise<Screened> {
    const sender = this.#sender;
    if (!sender) throw new Error("signup_screening is not registered in this process");
    const email = addressOf(request.email);
    const now = this.dependencies.now();
    const companyName = request.companyName?.trim().slice(0, SIGN_UP_DECISION_INPUT_CAP) || null;
    const foldedName = companyName ? foldedCompanyNameOf({ companyName }) : "";
    const userId = request.userId ?? null;
    const found = await this.#reuseOrFacts({
      door: request.door,
      email,
      userId,
      foldedName,
      exempt: request.exempt === true,
      now,
    });
    if ("recent" in found) {
      return {
        verdict: this.#verdictOf(found.recent),
        exempt: request.exempt === true,
        reused: true,
      };
    }

    const { facts } = found;
    const { mode } = this.dependencies;
    const name = request.name?.trim() || null;
    const keyed = companyName ? companySeriesKeyOf({ companyName }) : undefined;
    const series = keyed?.kind === "key" ? keyed : null;
    const screeningId = this.dependencies.newId();
    const answered = await this.layers.answer({
      screeningId,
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
      screeningId,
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
    // Before the fact goes out, so its subscriber never reads the attempt without it.
    await hooks.beforePublish?.({ screeningId, email }).catch((error: unknown) => {
      this.dependencies.signals.reportError(error, { tags: { part: "sign-up-screening" } });
    });
    // A refused company names its founder in the same command, so a failed send drops both.
    const switchOff =
      row.door === "company" &&
      row.underReview &&
      refusalIsEnforced({ mode, decision: row.decision });
    await this.#sendOrDrop({ sender, row, model: answered.model, switchOff });
    return { verdict: this.#verdictOf(row), exempt, reused: false };
  }

  /**
   * The attempt to answer again with, or the facts to screen afresh with: a sign-up refused, or
   * held for a missing answer, is screened again once its address was invited, so everything
   * records what the invitation changes. An account already held waits on staff instead.
   */
  async #reuseOrFacts(
    input: ReuseKey,
  ): Promise<{ recent: SignUpAttemptRow } | { facts: SignUpScreeningFacts }> {
    const recent = await this.#reusable(input);
    const read = () => this.dependencies.facts.readScreeningFacts({ email: input.email });
    const recheck =
      recent !== null &&
      recent.door !== "company" &&
      (recent.decision === "refuse" ||
        (input.door !== "existing" && isHeldForMissingAnswer(recent)));
    const facts = !recent || recheck ? await read() : null;
    if (recent && !facts?.invited) return { recent };
    return { facts: facts ?? (await read()) };
  }

  /**
   * Inside the reuse window a sign-up answers again for its address, and a company for its
   * founder and folded name, so renaming back and forth adds no attempt, fact or model call. An
   * existing account also answers from its hold for a missing answer, however old (ADR-223 v27).
   */
  async #reusable({
    door,
    email,
    userId,
    foldedName,
    exempt,
    now,
  }: ReuseKey): Promise<SignUpAttemptRow | null> {
    const since = now.subtract({ milliseconds: SIGN_UP_SCREENING_REUSE_MS });
    if (door !== "company") {
      const recent = await this.dependencies.attempts.findLatestSince({ email, since });
      if (recent || door !== "existing" || exempt) return recent;
      return this.#openMissingAnswerHold({ email, userId, now });
    }
    if (!userId || !foldedName) return null;
    const [recent] = await this.dependencies.attempts.findCompanyScreeningsSince({
      userId,
      foldedName,
      since,
      limit: 1,
    });
    return recent ?? null;
  }

  /**
   * The hold a sign-up was given for a missing answer and staff have not settled, when its link to
   * the account was never written: screening the account again must not end it.
   */
  async #openMissingAnswerHold({
    email,
    userId,
    now,
  }: Pick<ReuseKey, "email" | "userId" | "now">): Promise<SignUpAttemptRow | null> {
    const latest = await this.dependencies.attempts.findLatestSince({
      email,
      since: now.subtract({ milliseconds: SIGN_UP_ATTEMPT_RETENTION_MS }),
    });
    if (!latest?.underReview || !isHeldForMissingAnswer(latest)) return null;
    return latest.userId === null || latest.userId === userId ? latest : null;
  }

  /** A fact that cannot be sent drops its attempt, so the next sign-up screens anew. */
  async #sendOrDrop({
    sender,
    row,
    model,
    switchOff,
  }: {
    sender: ScreenedSender;
    row: SignUpAttemptRow;
    model: SignUpModelAnswer | null;
    switchOff: boolean;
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
        ...(switchOff && row.userId ? { switchOffUserId: row.userId } : {}),
        // The card reads a refusal by it, even when the mode changes before the worker runs.
        ...(this.dependencies.mode === "off" ? {} : { mode: this.dependencies.mode }),
      });
    } catch (failure) {
      await this.dependencies.attempts.delete({ screeningId: row.screeningId }).catch((dropped) => {
        this.dependencies.signals.reportError(dropped, { tags: { part: "sign-up-screening" } });
      });
      throw failure;
    }
  }

  /** Watch and off let everyone in; enforce refuses a refusal (ADR-223 decision 4). */
  #verdictOf(row: SignUpAttemptRow): SignUpScreening {
    return {
      screeningId: row.screeningId,
      door: row.door,
      decision: row.decision,
      decidedBy: row.decidedBy,
      signalIds: row.signalIds,
      underReview: row.underReview,
      allowed: !refusalIsEnforced({ mode: this.dependencies.mode, decision: row.decision }),
    };
  }
}
