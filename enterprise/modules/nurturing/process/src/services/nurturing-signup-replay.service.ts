// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { CioBatchCall, NurturingSignalOf } from "@langwatch/enterprise-nurturing-contract";
import {
  nurturingSignUpDataSchema,
  type OrganizationApi,
  type SignUpMembership,
} from "@langwatch/organization-contract";

import type { NurturingClaimRepository } from "../repositories/nurturing-claim.repository.ts";
import type { NurturingOrganizationCreatedRepository } from "../repositories/nurturing-organization-created.repository.ts";
import { readFor } from "../rules/nurturing-accept-read.rules.ts";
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
import type { NurturingSignupCurrentTraitsService } from "./nurturing-signup-current-traits.service.ts";
import type { NurturingService } from "./nurturing.service.ts";

export type SignupReplayDependencies = Readonly<{
  organizations: Pick<OrganizationApi, "findSignUpMemberships">;
  organizationsCreated: Pick<NurturingOrganizationCreatedRepository, "findOrganizationCreatedAt">;
  currentTraits: Pick<
    NurturingSignupCurrentTraitsService,
    "send" | "sendFlags" | "readTraces" | "readVariant" | "getPlan"
  >;
}>;

type Accepted = Readonly<{
  userId: string;
  user: Readonly<{ email: string | null; name: string | null }>;
  /** When the person signed up, epoch ms. */
  createdAt: number;
  acceptedAt: number;
  /** Treats this person as accepted; everyone else stays gated. */
  customerIo: NurturingService;
  /** The Accept's claims: what it takes or clears counts only once everything is sent. */
  claims: NurturingClaimRepository;
  /** The queue's 1-based delivery attempt of the Accept. */
  deliveryAttempt?: number;
}>;

/**
 * The rules stamp `createdAt` with the moment they send, which on replay is the Accept's: the
 * person's own sign-up date goes instead, as it did when the send was not held.
 */
function withSignUpDate({
  calls,
  accepted,
}: Readonly<{ calls: CioBatchCall[]; accepted: Accepted }>): CioBatchCall[] {
  const createdAt = unixSecondsOf(accepted.createdAt);
  return calls.map((call) =>
    call.type === "identify" ? { ...call, traits: { ...call.traits, createdAt } } : call,
  );
}

/**
 * What a person's organizations were not told while they waited: their current traits and usage,
 * each organization with the sign-up and joins marked held back, then its flags. Rejects when a call was
 * not taken; a mark is cleared only after its send, so a retry sends what is still owed.
 */
export class NurturingSignupReplayService {
  static create(dependencies: SignupReplayDependencies): NurturingSignupReplayService {
    return new NurturingSignupReplayService(dependencies);
  }

  private constructor(private readonly dependencies: SignupReplayDependencies) {}

  async replay(accepted: Accepted): Promise<void> {
    const { organizations } = this.dependencies;
    const { userId, customerIo, claims, deliveryAttempt } = accepted;
    const memberships = await readFor({
      step: "sign-up memberships",
      read: () => organizations.findSignUpMemberships({ userId }),
    });
    const owed = { userId, memberships, customerIo, claims, deliveryAttempt };
    await this.dependencies.currentTraits.send(owed);
    for (const membership of memberships) {
      await this.replayOrganization({ accepted, membership });
    }
    await this.dependencies.currentTraits.sendFlags({ userId, memberships, customerIo, claims });
  }

  private async replayOrganization({
    accepted,
    membership,
  }: Readonly<{ accepted: Accepted; membership: SignUpMembership }>): Promise<void> {
    const { userId, customerIo } = accepted;
    const { organizationId } = membership;
    const heldBack = NurturingHeldBackService.create(accepted.claims);
    const marked: HeldBack[] = [];
    for (const kind of ["signed_up", "invite_accepted", "sso_auto_added"] as const) {
      const send = { kind, userId, organizationId };
      const step = "held-back marks";
      if (await readFor({ step, read: () => heldBack.isMarked(send) })) marked.push(send);
    }
    const calls = (await this.callsFor({ accepted, membership, marked })).map((call) =>
      // One id per person and organization, so a retry is not counted twice.
      call.type === "track"
        ? { ...call, messageId: `${call.event}:${userId}:${organizationId}` }
        : call,
    );
    await customerIo.batchOrThrow(await this.withCompanyTraits({ calls, organizationId }));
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
    const traces = await this.dependencies.currentTraits.readTraces({ userId, organizationId });
    if (send.kind !== "signed_up") {
      const signal = this.joinSignal({ accepted, membership, kind: send.kind });
      return signal.kind === "invite_accepted"
        ? fireInviteAccepted({ signal, traces })
        : withSignUpDate({ calls: fireSsoAutoAdded({ signal, traces }), accepted });
    }
    // Only the answers: the stored record has since gained onboarding's own state.
    const answers = nurturingSignUpDataSchema.strip().safeParse(membership.signUpData ?? {});
    const calls = fireSignup({
      userId,
      email: user.email,
      name: user.name,
      organizationId,
      organizationName,
      signUpData: answers.success ? answers.data : undefined,
      primaryIntent: membership.primaryIntent,
      traces,
    });
    return withSignUpDate({ calls, accepted });
  }

  /**
   * Nurturing's copy of the creation time and the onboarding variant, as at creation, and the plan
   * as it is now: a sign-up's group says free, and a plan bought while held must not be undone.
   */
  private async withCompanyTraits({
    calls,
    organizationId,
  }: Readonly<{ calls: CioBatchCall[]; organizationId: string }>): Promise<CioBatchCall[]> {
    const { organizationCreatedAt } = await readFor({
      step: "the organization's creation time",
      read: () =>
        this.dependencies.organizationsCreated.findOrganizationCreatedAt({ organizationId }),
    });
    const { currentTraits } = this.dependencies;
    const variant = await currentTraits.readVariant({ organizationId });
    const plan = await currentTraits.getPlan({ organizationId });
    const created = {
      ...companyTraits({ projectCount: null, organizationCreatedAt }),
      ...(variant ? { onboarding_variant: variant } : {}),
      ...(plan.kind === "told" ? { plan: plan.plan } : {}),
    };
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
    const { customerIo, claims } = accepted;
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
