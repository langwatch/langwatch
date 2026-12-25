// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { CioBatchCall, CioPersonTraits } from "@langwatch/enterprise-nurturing-contract";
import { createTenantId } from "@langwatch/eventing";
import {
  nurturingSignUpDataSchema,
  type OrganizationApi,
  type SignUpMembership,
} from "@langwatch/organization-contract";

import type { NurturingClaimRepository } from "../repositories/nurturing-claim.repository.ts";
import type {
  NurturingMilestonesRepository,
  NurturingOrganizationRow,
} from "../repositories/nurturing-milestones.repository.ts";
import type { NurturingOrganizationPlanReadRepository } from "../repositories/nurturing-organization-plan.repository.ts";
import type { NurturingProjectPlacementRepository } from "../repositories/nurturing-project-placement.repository.ts";
import type { NurturingProjectUsageReadRepository } from "../repositories/nurturing-project-usage.repository.ts";
import { readFor } from "../rules/nurturing-accept-read.rules.ts";
import { unixSecondsOf } from "../rules/nurturing-customer-io-timestamp.rules.ts";
import { fireGuidedOnboardingBackfill } from "../rules/nurturing-guided-onboarding-service.rules.ts";
import { type KnownTraces, knownTraceTraits } from "../rules/nurturing-member-facts.rules.ts";
import { customerIoPlanOf } from "../rules/nurturing-subscription-sync-service.rules.ts";
import {
  HELD_ORGANIZATION_FLAGS,
  HELD_PERSON_FLAGS,
  type HeldFlag,
  NurturingHeldBackService,
} from "./nurturing-held-back.service.ts";
import type { NurturingMemberFactsService } from "./nurturing-member-facts.service.ts";
import type { UsageSyncOutcome } from "./nurturing-organization-usage.service.ts";
import type { NurturingService } from "./nurturing.service.ts";

type OnboardingVariant = Awaited<
  ReturnType<OrganizationApi["readGuidedOnboardingState"]>
>["variant"];

/**
 * Attempts an Accept gets while it waits for an organization's usage inputs: about 27 minutes of
 * backoff at most, as a key's first request. Then it goes without the usage.
 */
export const SIGN_UP_USAGE_INPUTS_ATTEMPTS = 13;

export type SignupCurrentTraitsDependencies = Readonly<{
  memberFacts: Pick<NurturingMemberFactsService, "tracesOfPerson">;
  organizations: Pick<OrganizationApi, "readGuidedOnboardingState">;
  placements: Pick<NurturingProjectPlacementRepository, "findProjectIds">;
  projectUsage: NurturingProjectUsageReadRepository;
  plans: NurturingOrganizationPlanReadRepository;
  milestones: Pick<NurturingMilestonesRepository, "findOrganization">;
  /** Sends the organization's current usage traits, as a change to one of its projects does. */
  syncUsage: (input: {
    projectId: string;
    customerIo: NurturingService;
    claims: NurturingClaimRepository;
  }) => Promise<UsageSyncOutcome>;
  /** Lines carry ids and a reason, never an email. */
  logger: Readonly<{
    warn(payload: Readonly<Record<string, unknown>>, message: string): void;
  }>;
}>;

/** What billing has told of an organization's plan, as Customer.io's `plan`. */
export type KnownPlan = Readonly<{ kind: "told"; plan: string } | { kind: "untold" }>;

/**
 * What an accepted person's traits read now, sent before anything a campaign starts on. A read
 * that fails fails the acceptance, naming what could not be read.
 */
export class NurturingSignupCurrentTraitsService {
  static create(
    dependencies: SignupCurrentTraitsDependencies,
  ): NurturingSignupCurrentTraitsService {
    return new NurturingSignupCurrentTraitsService(dependencies);
  }

  private constructor(private readonly dependencies: SignupCurrentTraitsDependencies) {}

  async send({
    userId,
    memberships,
    customerIo,
    claims,
    deliveryAttempt,
  }: Readonly<{
    userId: string;
    memberships: readonly SignUpMembership[];
    customerIo: NurturingService;
    claims: NurturingClaimRepository;
    /** The queue's 1-based delivery attempt; absent counts as the first, so the job still retries. */
    deliveryAttempt?: number;
  }>): Promise<void> {
    const traits = await this.personTraits({ userId, memberships });
    if (Object.keys(traits).length > 0) {
      await customerIo.batchOrThrow([{ type: "identify", userId, traits }]);
    }
    for (const { organizationId } of memberships) {
      await readFor({
        step: "usage inputs",
        read: () => this.sendUsage({ userId, organizationId, customerIo, claims, deliveryAttempt }),
      });
    }
  }

  /**
   * Fails while an organization the person signed up lacks its copies, which lag their facts. One
   * they only joined may predate the creation copy and never have it, so it is not waited for.
   * The wait ends at {@link SIGN_UP_USAGE_INPUTS_ATTEMPTS}.
   */
  private async sendUsage({
    userId,
    organizationId,
    customerIo,
    claims,
    deliveryAttempt,
  }: Readonly<{
    userId: string;
    organizationId: string;
    customerIo: NurturingService;
    claims: NurturingClaimRepository;
    deliveryAttempt?: number;
  }>): Promise<void> {
    const [projectId] = await this.dependencies.placements.findProjectIds({ organizationId });
    if (!projectId) return;
    const outcome = await this.dependencies.syncUsage({ projectId, customerIo, claims });
    if (outcome === "done") return;
    const signUp = { kind: "signed_up", userId, organizationId } as const;
    if (!(await NurturingHeldBackService.create(claims).isMarked(signUp))) return;
    const attempt = deliveryAttempt ?? 1;
    if (attempt < SIGN_UP_USAGE_INPUTS_ATTEMPTS) {
      throw new Error("the organization's usage inputs are not recorded yet");
    }
    this.dependencies.logger.warn(
      { organizationId, userId, reason: "usage_inputs_not_recorded", deliveryAttempt: attempt },
      "an organization's usage inputs are still not recorded after the retries; its usage is skipped",
    );
  }

  /**
   * The flags sign-up and joins send as false, as they read now: their facts were dropped while
   * the person waited. Then a coding agent the organization uses, and the one-off flags marked
   * held back. Sent after those; a flag with nothing to read is left out.
   */
  async sendFlags({
    userId,
    memberships,
    customerIo,
    claims,
  }: Readonly<{
    userId: string;
    memberships: readonly SignUpMembership[];
    customerIo: NurturingService;
    claims: NurturingClaimRepository;
  }>): Promise<void> {
    const organizationIds = memberships.map(({ organizationId }) => organizationId);
    if (organizationIds.length === 0) return;
    const [prompts, subscription, rows, held] = await Promise.all([
      readFor({
        step: "has_prompts",
        read: () => this.hasPrompts(organizationIds),
      }),
      readFor({
        step: "has_subscription",
        read: () => this.hasSubscription(organizationIds),
      }),
      readFor({
        step: "has_evaluations, has_simulations and uses_coding_agent",
        read: () => this.organizationRows(organizationIds),
      }),
      readFor({
        step: "held-back flags",
        read: () => this.heldFlags({ userId, organizationIds, claims }),
      }),
    ]);
    const traits: Partial<CioPersonTraits> = {
      has_prompts: prompts,
      ...(subscription === undefined ? {} : { has_subscription: subscription }),
      ...runFlagsOf(rows),
      ...codingTraitsOf(rows),
      ...Object.fromEntries(
        held.filter((flag) => !flag.organizationId).map(({ trait }) => [trait, true]),
      ),
    };
    const groups: CioBatchCall[] = held.flatMap(({ trait, organizationId }) =>
      organizationId
        ? [{ type: "group", userId, groupId: organizationId, traits: { [trait]: true } }]
        : [],
    );
    await customerIo.batchOrThrow([{ type: "identify", userId, traits }, ...groups]);
    const heldBack = NurturingHeldBackService.create(claims);
    for (const flag of held) await heldBack.clearFlag(flag);
  }

  /** The organization's onboarding variant; null when it was given none. */
  readVariant({
    organizationId,
  }: Readonly<{ organizationId: string }>): Promise<OnboardingVariant> {
    return readFor({
      step: "onboarding variant",
      read: async () =>
        (await this.dependencies.organizations.readGuidedOnboardingState({ organizationId }))
          .variant,
    });
  }

  /** The organization's plan as Customer.io's `plan`, or `untold` when billing has told none. */
  getPlan({ organizationId }: Readonly<{ organizationId: string }>): Promise<KnownPlan> {
    return readFor({
      step: "the organization's plan",
      read: async () => {
        const plan = await this.planOf(organizationId);
        return plan === undefined ? { kind: "untold" } : { kind: "told", plan };
      },
    });
  }

  readTraces(input: Readonly<{ userId: string; organizationId: string }>): Promise<KnownTraces> {
    return readFor({
      step: "traces",
      read: () => this.dependencies.memberFacts.tracesOfPerson(input),
    });
  }

  private async hasPrompts(organizationIds: readonly string[]): Promise<boolean> {
    const placed = await Promise.all(
      organizationIds.map((organizationId) =>
        this.dependencies.placements.findProjectIds({ organizationId }),
      ),
    );
    const rows = await this.dependencies.projectUsage.findForProjects({
      projectIds: placed.flat(),
    });
    return rows.some(({ promptIds }) => promptIds.length > 0);
  }

  /** Undefined when billing has told no plan for any of the organizations. */
  private async hasSubscription(organizationIds: readonly string[]): Promise<boolean | undefined> {
    const reads = await Promise.all(organizationIds.map((id) => this.planOf(id)));
    const plans = reads.filter((plan) => plan !== undefined);
    return plans.length === 0 ? undefined : plans.some((plan) => plan !== "free");
  }

  private async planOf(organizationId: string): Promise<string | undefined> {
    const read = await this.dependencies.plans.get(organizationId, {
      aggregateId: organizationId,
      tenantId: createTenantId(organizationId),
    });
    if (read.kind !== "folded") return undefined;
    const { held } = read.state;
    return held.outcome === "held" && held.fact.plan ? customerIoPlanOf(held.fact.plan) : undefined;
  }

  private async organizationRows(
    organizationIds: readonly string[],
  ): Promise<NurturingOrganizationRow[]> {
    const rows = await Promise.all(
      organizationIds.map((organizationId) =>
        this.dependencies.milestones.findOrganization({ organizationId }),
      ),
    );
    return rows.flat();
  }

  private async heldFlags({
    userId,
    organizationIds,
    claims,
  }: Readonly<{
    userId: string;
    organizationIds: readonly string[];
    claims: NurturingClaimRepository;
  }>): Promise<HeldFlag[]> {
    const heldBack = NurturingHeldBackService.create(claims);
    const candidates: HeldFlag[] = [
      ...HELD_PERSON_FLAGS.map((trait) => ({ trait, userId })),
      ...organizationIds.flatMap((organizationId) =>
        HELD_ORGANIZATION_FLAGS.map((trait) => ({ trait, userId, organizationId })),
      ),
    ];
    const marked = await Promise.all(candidates.map((flag) => heldBack.isFlagMarked(flag)));
    return candidates.filter((_, index) => marked[index]);
  }

  private async personTraits({
    userId,
    memberships,
  }: Readonly<{
    userId: string;
    memberships: readonly SignUpMembership[];
  }>): Promise<Partial<CioPersonTraits>> {
    let traits: Partial<CioPersonTraits> = {};
    for (const { organizationId, signUpData } of memberships) {
      const answers = nurturingSignUpDataSchema.strip().safeParse(signUpData ?? {});
      const usage = answers.success ? answers.data.usage : undefined;
      const guided = await readFor({
        step: "guided onboarding",
        read: () => this.guidedTraits({ userId, organizationId }),
      });
      traits = { ...traits, ...(usage ? { signup_usage: usage } : {}), ...guided };
    }
    const [first] = memberships;
    if (!first) return traits;
    const { organizationId } = first;
    // Read across every organization of the person, so one read answers for all of them.
    const traces = await this.readTraces({ userId, organizationId });
    return { ...traits, ...knownTraceTraits(traces) };
  }

  private async guidedTraits({
    userId,
    organizationId,
  }: Readonly<{ userId: string; organizationId: string }>): Promise<Partial<CioPersonTraits>> {
    const { state, variant } = await this.dependencies.organizations.readGuidedOnboardingState({
      organizationId,
    });
    const calls = fireGuidedOnboardingBackfill({ userId, organizationId, variant, state });
    const identify = calls.find((call) => call.type === "identify");
    return identify?.type === "identify" ? identify.traits : {};
  }
}

function runFlagsOf(rows: readonly NurturingOrganizationRow[]): Partial<CioPersonTraits> {
  if (rows.length === 0) return {};
  return {
    has_evaluations: rows.some(({ evaluationCount }) => evaluationCount > 0),
    has_simulations: rows.some(({ simulationRunCount }) => simulationRunCount > 0),
  };
}

/** As a coding agent's first session tells its organization's members, from the earliest one. */
function codingTraitsOf(rows: readonly NurturingOrganizationRow[]): Partial<CioPersonTraits> {
  const sessions = rows.filter((row) => row.codingFirstSessionAt !== null);
  const [first] = sessions.toSorted(
    (a, b) => (a.codingFirstSessionAt ?? 0) - (b.codingFirstSessionAt ?? 0),
  );
  if (!first || first.codingFirstSessionAt === null) return {};
  return {
    uses_coding_agent: true,
    coding_first_session_at: unixSecondsOf(first.codingFirstSessionAt),
    coding_agent_types: first.codingAgentTypes,
  };
}
