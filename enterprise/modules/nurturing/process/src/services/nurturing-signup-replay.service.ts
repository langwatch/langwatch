// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { CioBatchCall, NurturingSignalOf } from "@langwatch/enterprise-nurturing-contract";
import {
  nurturingSignUpDataSchema,
  type OrganizationApi,
  type SignUpMembership,
} from "@langwatch/organization-contract";

import type { NurturingClaimRepository } from "../repositories/nurturing-claim.repository.ts";
import type { NurturingOrganizationCreatedRepository } from "../repositories/nurturing-organization-created.repository.ts";
import type { NurturingProjectPlacementRepository } from "../repositories/nurturing-project-placement.repository.ts";
import { companyTraits } from "../rules/nurturing-company-traits.rules.ts";
import { unixSecondsOf } from "../rules/nurturing-customer-io-timestamp.rules.ts";
import {
  fireInviteAccepted,
  fireSsoAutoAdded,
  seatTraitOf,
} from "../rules/nurturing-membership-join-service.rules.ts";
import { fireSignup } from "../rules/nurturing-signup-identification-service.rules.ts";
import { type HeldBack, NurturingHeldBackService } from "./nurturing-held-back.service.ts";
import { NurturingJoinedOrganizationService } from "./nurturing-joined-organization.service.ts";
import type { NurturingMemberFactsService } from "./nurturing-member-facts.service.ts";
import type { NurturingService } from "./nurturing.service.ts";

export type SignupReplayDependencies = Readonly<{
  claims: NurturingClaimRepository;
  organizations: Pick<OrganizationApi, "findSignUpMemberships">;
  memberFacts: Pick<NurturingMemberFactsService, "tracesOfPerson">;
  organizationsCreated: Pick<NurturingOrganizationCreatedRepository, "findOrganizationCreatedAt">;
  placements: Pick<NurturingProjectPlacementRepository, "findProjectIds">;
  /** Sends the organization's current usage traits, as a change to one of its projects does. */
  syncUsage: (input: { projectId: string; customerIo: NurturingService }) => Promise<void>;
}>;

type Accepted = Readonly<{
  userId: string;
  user: Readonly<{ email: string | null; name: string | null }>;
  /** Epoch ms. */
  createdAt: number;
  acceptedAt: number;
  /** Treats this person as accepted; everyone else stays gated. */
  customerIo: NurturingService;
}>;

/**
 * What a person's organizations were not told while they waited: each organization, then the
 * sign-up and joins that were marked held back, then its current usage. Rejects when a call was
 * not taken; a mark is cleared only after its send, so a retry sends what is still owed.
 */
export class NurturingSignupReplayService {
  static create(dependencies: SignupReplayDependencies): NurturingSignupReplayService {
    return new NurturingSignupReplayService(dependencies);
  }

  private constructor(private readonly dependencies: SignupReplayDependencies) {}

  async replay(accepted: Accepted): Promise<void> {
    const { organizations } = this.dependencies;
    const memberships = await organizations.findSignUpMemberships({ userId: accepted.userId });
    for (const membership of memberships) {
      await this.replayOrganization({ accepted, membership });
    }
    for (const { organizationId } of memberships) {
      const [projectId] = await this.dependencies.placements.findProjectIds({ organizationId });
      if (projectId) {
        await this.dependencies.syncUsage({ projectId, customerIo: accepted.customerIo });
      }
    }
  }

  private async replayOrganization({
    accepted,
    membership,
  }: Readonly<{ accepted: Accepted; membership: SignUpMembership }>): Promise<void> {
    const { userId, customerIo } = accepted;
    const { organizationId } = membership;
    const heldBack = NurturingHeldBackService.create(this.dependencies.claims);
    const marked: HeldBack[] = [];
    for (const kind of ["signed_up", "invite_accepted", "sso_auto_added"] as const) {
      const send = { kind, userId, organizationId };
      if (await heldBack.isMarked(send)) marked.push(send);
    }
    const calls = (await this.callsFor({ accepted, membership, marked })).map((call) =>
      // One id per person and organization, so a retry is not counted twice.
      call.type === "track"
        ? { ...call, messageId: `${call.event}:${userId}:${organizationId}` }
        : call,
    );
    await customerIo.batchOrThrow(await this.withCreatedAt({ calls, organizationId }));
    for (const send of marked) {
      if (send.kind !== "signed_up") await this.trackJoined({ accepted, membership, send });
      await heldBack.clear(send);
    }
  }

  /** A marked sign-up or join makes its normal calls; otherwise only the organization link. */
  private async callsFor({
    accepted,
    membership,
    marked,
  }: Readonly<{
    accepted: Accepted;
    membership: SignUpMembership;
    marked: readonly HeldBack[];
  }>): Promise<CioBatchCall[]> {
    const { userId, user } = accepted;
    const { organizationId, organizationName, role } = membership;
    const [send] = marked;
    if (!send) {
      const { seat } = seatTraitOf(role);
      return [
        {
          type: "group",
          userId,
          groupId: organizationId,
          traits: {
            name: organizationName,
            ...(seat ? { relationshipAttributes: { seat } } : {}),
          },
        },
      ];
    }
    const traces = await this.dependencies.memberFacts.tracesOfPerson({ userId, organizationId });
    if (send.kind !== "signed_up") {
      const signal = this.joinSignal({ accepted, membership, kind: send.kind });
      return signal.kind === "invite_accepted"
        ? fireInviteAccepted({ signal, traces })
        : fireSsoAutoAdded({ signal, traces });
    }
    // Only the answers: the stored record has since gained onboarding's own state.
    const answers = nurturingSignUpDataSchema.strip().safeParse(membership.signUpData ?? {});
    return fireSignup({
      userId,
      email: user.email,
      name: user.name,
      organizationId,
      organizationName,
      signUpData: answers.success ? answers.data : undefined,
      primaryIntent: membership.primaryIntent,
      traces,
    }).map((call) => {
      if (call.type !== "identify") return call;
      const createdAt = unixSecondsOf(accepted.createdAt);
      return { ...call, traits: { ...call.traits, createdAt } };
    });
  }

  /** Nurturing's own copy of the creation time goes on the organization, as at creation. */
  private async withCreatedAt({
    calls,
    organizationId,
  }: Readonly<{ calls: CioBatchCall[]; organizationId: string }>): Promise<CioBatchCall[]> {
    const { organizationCreatedAt } =
      await this.dependencies.organizationsCreated.findOrganizationCreatedAt({ organizationId });
    const created = companyTraits({ projectCount: null, organizationCreatedAt });
    return calls.map((call) =>
      call.type === "group" ? { ...call, traits: { ...call.traits, ...created } } : call,
    );
  }

  private async trackJoined({
    accepted,
    membership,
    send,
  }: Readonly<{ accepted: Accepted; membership: SignUpMembership; send: HeldBack }>) {
    if (send.kind === "signed_up") return;
    const { customerIo } = accepted;
    const { claims } = this.dependencies;
    const joined = NurturingJoinedOrganizationService.create({ claims, customerIo });
    const signal = this.joinSignal({ accepted, membership, kind: send.kind });
    if (!(await joined.deliver(signal))) throw new Error("joined_organization was not taken");
  }

  private joinSignal({
    accepted,
    membership,
    kind,
  }: Readonly<{
    accepted: Accepted;
    membership: SignUpMembership;
    kind: "invite_accepted" | "sso_auto_added";
  }>): NurturingSignalOf<"invite_accepted"> | NurturingSignalOf<"sso_auto_added"> {
    const { userId, acceptedAt } = accepted;
    const { organizationId, organizationName, role } = membership;
    return {
      kind,
      sourceEventId: `${organizationId}:${userId}`,
      tenantId: userId,
      occurredAt: acceptedAt,
      userId,
      organizationId,
      organizationName,
      role,
    };
  }
}
