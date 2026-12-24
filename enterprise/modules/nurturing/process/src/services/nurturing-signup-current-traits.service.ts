// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { CioPersonTraits } from "@langwatch/enterprise-nurturing-contract";
import { createLogger } from "@langwatch/observability";
import {
  nurturingSignUpDataSchema,
  type OrganizationApi,
  type SignUpMembership,
} from "@langwatch/organization-contract";

import type { NurturingProjectPlacementRepository } from "../repositories/nurturing-project-placement.repository.ts";
import { fireGuidedOnboardingBackfill } from "../rules/nurturing-guided-onboarding-service.rules.ts";
import { type KnownTraces, knownTraceTraits } from "../rules/nurturing-member-facts.rules.ts";
import type { NurturingMemberFactsService } from "./nurturing-member-facts.service.ts";
import type { NurturingService } from "./nurturing.service.ts";

const logger = createLogger("langwatch:nurturing:sign-up-current-traits");

export type TracesRead =
  | Readonly<{ outcome: "read"; traces: KnownTraces }>
  | Readonly<{ outcome: "unread" }>;

export type SignupCurrentTraitsDependencies = Readonly<{
  memberFacts: Pick<NurturingMemberFactsService, "tracesOfPerson">;
  organizations: Pick<OrganizationApi, "readGuidedOnboardingState">;
  placements: Pick<NurturingProjectPlacementRepository, "findProjectIds">;
  /** Sends the organization's current usage traits, as a change to one of its projects does. */
  syncUsage: (input: { projectId: string; customerIo: NurturingService }) => Promise<void>;
}>;

/**
 * What an accepted person's traits read now, sent before anything a campaign starts on. A read
 * or a usage sync that fails is logged and left out; the rest of the acceptance still goes.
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
  }: Readonly<{
    userId: string;
    memberships: readonly SignUpMembership[];
    customerIo: NurturingService;
  }>): Promise<void> {
    const traits = await this.personTraits({ userId, memberships });
    if (Object.keys(traits).length > 0) {
      await customerIo.batchOrThrow([{ type: "identify", userId, traits }]);
    }
    for (const { organizationId } of memberships) {
      await this.orNothing("usage", async () => {
        const [projectId] = await this.dependencies.placements.findProjectIds({ organizationId });
        if (projectId) await this.dependencies.syncUsage({ projectId, customerIo });
      });
    }
  }

  /** `unread` when the read failed, which tells Customer.io nothing about traces. */
  async readTraces(
    input: Readonly<{ userId: string; organizationId: string }>,
  ): Promise<TracesRead> {
    const traces = await this.orNothing("traces", () =>
      this.dependencies.memberFacts.tracesOfPerson(input),
    );
    return traces ? { outcome: "read", traces } : { outcome: "unread" };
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
      const guided = await this.orNothing("guided onboarding", () =>
        this.guidedTraits({ userId, organizationId }),
      );
      traits = { ...traits, ...(usage ? { signup_usage: usage } : {}), ...guided };
    }
    const [first] = memberships;
    if (!first) return traits;
    const { organizationId } = first;
    // Read across every organization of the person, so one read answers for all of them.
    const read = await this.readTraces({ userId, organizationId });
    return read.outcome === "read" ? { ...traits, ...knownTraceTraits(read.traces) } : traits;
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

  private async orNothing<Value>(
    part: string,
    run: () => Promise<Value>,
  ): Promise<Value | undefined> {
    try {
      return await run();
    } catch (error) {
      logger.warn({ error, part }, "an accepted sign-up's current traits could not be sent");
      return undefined;
    }
  }
}
