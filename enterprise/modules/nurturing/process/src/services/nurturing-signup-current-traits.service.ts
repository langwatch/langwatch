// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { CioPersonTraits } from "@langwatch/enterprise-nurturing-contract";
import { createTenantId } from "@langwatch/eventing";
import {
  nurturingSignUpDataSchema,
  type OrganizationApi,
  type SignUpMembership,
} from "@langwatch/organization-contract";

import type { NurturingClaimRepository } from "../repositories/nurturing-claim.repository.ts";
import type { NurturingMilestonesRepository } from "../repositories/nurturing-milestones.repository.ts";
import type { NurturingOrganizationPlanReadRepository } from "../repositories/nurturing-organization-plan.repository.ts";
import type { NurturingProjectPlacementRepository } from "../repositories/nurturing-project-placement.repository.ts";
import type { NurturingProjectUsageReadRepository } from "../repositories/nurturing-project-usage.repository.ts";
import { readFor } from "../rules/nurturing-accept-read.rules.ts";
import { fireGuidedOnboardingBackfill } from "../rules/nurturing-guided-onboarding-service.rules.ts";
import { type KnownTraces, knownTraceTraits } from "../rules/nurturing-member-facts.rules.ts";
import { customerIoPlanOf } from "../rules/nurturing-subscription-sync-service.rules.ts";
import type { NurturingMemberFactsService } from "./nurturing-member-facts.service.ts";
import type { NurturingService } from "./nurturing.service.ts";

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
  }) => Promise<void>;
}>;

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
  }: Readonly<{
    userId: string;
    memberships: readonly SignUpMembership[];
    customerIo: NurturingService;
    claims: NurturingClaimRepository;
  }>): Promise<void> {
    const traits = await this.personTraits({ userId, memberships });
    if (Object.keys(traits).length > 0) {
      await customerIo.batchOrThrow([{ type: "identify", userId, traits }]);
    }
    for (const { organizationId } of memberships) {
      await readFor({
        step: "usage inputs",
        read: async () => {
          const [projectId] = await this.dependencies.placements.findProjectIds({ organizationId });
          if (projectId) await this.dependencies.syncUsage({ projectId, customerIo, claims });
        },
      });
    }
  }

  /**
   * The flags sign-up and joins send as false, as they read now: their facts were dropped while
   * the person waited. Sent after those, and a flag with nothing to read is left out.
   */
  async sendFlags({
    userId,
    memberships,
    customerIo,
  }: Readonly<{
    userId: string;
    memberships: readonly SignUpMembership[];
    customerIo: NurturingService;
  }>): Promise<void> {
    const organizationIds = memberships.map(({ organizationId }) => organizationId);
    if (organizationIds.length === 0) return;
    const [prompts, subscription, runs] = await Promise.all([
      readFor({
        step: "has_prompts",
        read: () => this.hasPrompts(organizationIds),
      }),
      readFor({
        step: "has_subscription",
        read: () => this.hasSubscription(organizationIds),
      }),
      readFor({
        step: "has_evaluations and has_simulations",
        read: () => this.runFlags(organizationIds),
      }),
    ]);
    const traits: Partial<CioPersonTraits> = {
      has_prompts: prompts,
      ...(subscription === undefined ? {} : { has_subscription: subscription }),
      ...runs,
    };
    if (Object.keys(traits).length === 0) return;
    await customerIo.batchOrThrow([{ type: "identify", userId, traits }]);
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
    const reads = await Promise.all(
      organizationIds.map((organizationId) =>
        this.dependencies.plans.get(organizationId, {
          aggregateId: organizationId,
          tenantId: createTenantId(organizationId),
        }),
      ),
    );
    const plans = reads.flatMap((read) => {
      if (read.kind !== "folded") return [];
      const { held } = read.state;
      return held.outcome === "held" && held.fact.plan ? [customerIoPlanOf(held.fact.plan)] : [];
    });
    return plans.length === 0 ? undefined : plans.some((plan) => plan !== "free");
  }

  private async runFlags(organizationIds: readonly string[]): Promise<Partial<CioPersonTraits>> {
    const rows = await Promise.all(
      organizationIds.map((organizationId) =>
        this.dependencies.milestones.findOrganization({ organizationId }),
      ),
    );
    const counted = rows.flat();
    if (counted.length === 0) return {};
    return {
      has_evaluations: counted.some(({ evaluationCount }) => evaluationCount > 0),
      has_simulations: counted.some(({ simulationRunCount }) => simulationRunCount > 0),
    };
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
