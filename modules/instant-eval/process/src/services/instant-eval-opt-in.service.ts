/**
 * An organization's own switch for Instant Evals (main #8348): a self-serve
 * organization on the hosted service throws it from the refusal popover; an
 * enterprise one is offered a word with us, and a self-hosted install is told why (main #8416).
 * @see modules/instant-eval/specs/instant-eval-opt-in.feature
 */

import type { ConnectServiceState } from "@langwatch/enterprise-licensing-contract";
import {
  type InstantEvalAccessStatus,
  type InstantEvalOptInAccess,
  type InstantEvalOptInOffer,
  InstantEvalOptInNotOfferedError,
  type SelfHostedInstantEvalOffer,
  type SelfHostedJudgeAccess,
} from "@langwatch/instant-eval-contract";
import { ProjectNotFoundError } from "@langwatch/project-contract";

import type { InstantEvalJudgeRoute } from "../rules/instant-eval-judge-choice.rules.ts";
import type {
  InstantEvalHostedSwitchReader,
  InstantEvalPlanReader,
} from "./instant-eval-access.service.ts";

/** The peers the offer and the switch ask, each narrowed to one question. */
export interface InstantEvalOptInPeers
  extends InstantEvalPlanReader, InstantEvalHostedSwitchReader {
  findOrganizationId(projectId: string): Promise<string | undefined>;
  /** Whether this is the hosted service; a self-hosted install is never offered the switch. */
  isSaas(): boolean;
  /** Where the deployment's judge runs; asked on a self-hosted install only. */
  judgeRoute(): Promise<InstantEvalJudgeRoute>;
  /** Whether the organization's license names Instant Evals, and whether an admin left them on. */
  licenseStateOf(organizationId: string): Promise<ConnectServiceState>;
  /** The authority the switch's route declares (`organization:manage`), asked of the reader. */
  mayManageOrganization(input: { userId: string; organizationId: string }): Promise<boolean>;
  isReleased(input: { projectId: string }): Promise<boolean>;
  isHostedReleased(input: { projectId: string }): Promise<boolean>;
  recordOptIn(input: { organizationId: string; userId: string }): Promise<void>;
  /** Withdraws the organization's consent, so its own switch reads off again. */
  clearOptIn(input: { organizationId: string }): Promise<void>;
}

export class InstantEvalOptInService {
  private constructor(private readonly peers: InstantEvalOptInPeers) {}

  static create({ peers }: { peers: InstantEvalOptInPeers }): InstantEvalOptInService {
    return new InstantEvalOptInService(peers);
  }

  /** Released or not, and what the popover offers; the organization is the project's. */
  async getAccess({
    projectId,
    userId,
  }: {
    projectId: string;
    userId: string;
  }): Promise<InstantEvalOptInAccess> {
    const organizationId = await this.organizationOf(projectId);
    const [released, hostedReleased, offer, viaConnect] = await Promise.all([
      this.peers.isReleased({ projectId }),
      this.peers.isHostedReleased({ projectId }),
      this.offerFor({ projectId, organizationId, userId }),
      this.judgesThroughConnect(),
    ]);
    return { released, hostedReleased, offer, viaConnect };
  }

  /**
   * Refused, and nothing recorded, where the popover offers a word with us or LangWatch switched
   * hosted off. The member's authority is the route's declared permission, not asked again.
   */
  async optIn({
    projectId,
    userId,
  }: {
    projectId: string;
    userId: string;
  }): Promise<InstantEvalOptInAccess> {
    const organizationId = await this.organizationOf(projectId);
    await this.refuseUnlessSwitchOffered({ projectId, organizationId });
    await this.peers.recordOptIn({ organizationId, userId });
    // The switch is thrown on the hosted service only, which never judges through Connect.
    return { released: true, hostedReleased: true, offer: "enable", viaConnect: false };
  }

  /**
   * The switch thrown back from Settings: the consent is withdrawn until a member switches it on
   * again. Refused like `optIn` where the switch decides nothing, so no audit row claims a change.
   * The answer is the access read again, so Settings shows what the member is now offered.
   */
  async optOut({
    projectId,
    userId,
  }: {
    projectId: string;
    userId: string;
  }): Promise<InstantEvalOptInAccess> {
    const organizationId = await this.organizationOf(projectId);
    await this.refuseUnlessSwitchOffered({ projectId, organizationId });
    await this.peers.clearOptIn({ organizationId });
    return this.getAccess({ projectId, userId });
  }

  /**
   * The status a credential reads, with no member to ask: released or not, and the organization's
   * own switch, which applies only where the popover would offer it.
   */
  async getStatus({ projectId }: { projectId: string }): Promise<InstantEvalAccessStatus> {
    const organizationId = await this.organizationOf(projectId);
    const [hostedReleased, switchOffered] = await Promise.all([
      this.peers.isHostedReleased({ projectId }),
      this.offersSwitchTo({ projectId, organizationId }),
    ]);
    // Read once: a hosted release is a release, so the two fields never disagree mid-switch.
    const released = hostedReleased || (await this.peers.isReleased({ projectId }));
    if (!switchOffered) return { released, hostedReleased, organizationSwitch: "not_offered" };
    // Where the switch is offered, LangWatch's model is released by the switch alone.
    return { released, hostedReleased, organizationSwitch: hostedReleased ? "on" : "off" };
  }

  /**
   * Whether the project's organization decides Instant Evals by its own switch: the hosted service,
   * not an enterprise plan, and LangWatch's model not switched off for it. The search bar asks it
   * to tell a sentence that would have been an Instant Eval from one that never could be.
   */
  async offersSwitch({ projectId }: { projectId: string }): Promise<boolean> {
    const organizationId = await this.peers.findOrganizationId(projectId);
    if (!organizationId) return false;
    return this.offersSwitchTo({ projectId, organizationId });
  }

  /** Where LangWatch switched hosted off, the plan decides, or the install's licence does. */
  private async refuseUnlessSwitchOffered(input: {
    projectId: string;
    organizationId: string;
  }): Promise<void> {
    if (await this.isHostedOff(input)) {
      throw new InstantEvalOptInNotOfferedError({ deployment: "hosted_off" });
    }
    if (!(await this.switchOffered(input.organizationId))) {
      const deployment = this.peers.isSaas() ? "enterprise" : "self_hosted";
      throw new InstantEvalOptInNotOfferedError({ deployment });
    }
  }

  private async offersSwitchTo(input: {
    projectId: string;
    organizationId: string;
  }): Promise<boolean> {
    if (await this.isHostedOff(input)) return false;
    return this.switchOffered(input.organizationId);
  }

  /** A self-hosted install judging through LangWatch: "can't run" then names its two hosts. */
  private async judgesThroughConnect(): Promise<boolean> {
    if (this.peers.isSaas()) return false;
    return (await this.peers.judgeRoute()) === "connect";
  }

  private async offerFor({
    projectId,
    organizationId,
    userId,
  }: {
    projectId: string;
    organizationId: string;
    userId: string;
  }): Promise<InstantEvalOptInOffer> {
    if (!this.peers.isSaas()) return this.selfHostedOffer(organizationId);
    // Never the switch: the popover then asks for an own model, and LangWatch Instant (preview) is
    // not listed.
    if (await this.isHostedOff({ projectId, organizationId })) return "contact_us";
    if (!(await this.switchOffered(organizationId))) return "contact_us";
    if (!(await this.peers.mayManageOrganization({ userId, organizationId }))) return "ask_admin";
    return "enable";
  }

  /** A self-hosted organization's judge access for the checkup; no project or member is read. */
  async getSelfHostedJudgeAccess({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<SelfHostedJudgeAccess> {
    const route = await this.peers.judgeRoute();
    if (route === "connect") {
      // The license read, never the judge's cached answer, which classification also trusts.
      const license = await this.peers.licenseStateOf(organizationId);
      if (license.isSwitchedOn) return "available";
    }
    return this.offerOnRoute({ route, organizationId });
  }

  /**
   * Why a self-hosted install is not released, from its judge and its license; the plan is
   * never read. Entitled and switched on leaves a credential it cannot present (main #8416).
   */
  private async selfHostedOffer(organizationId: string): Promise<SelfHostedInstantEvalOffer> {
    return this.offerOnRoute({ route: await this.peers.judgeRoute(), organizationId });
  }

  private async offerOnRoute({
    route,
    organizationId,
  }: {
    route: InstantEvalJudgeRoute;
    organizationId: string;
  }): Promise<SelfHostedInstantEvalOffer> {
    if (route === "off" || route === "own_key") return "ask_operator";
    if (route === "disconnected") return "not_connected";
    const license = await this.peers.licenseStateOf(organizationId);
    if (!license.isEntitled) return "not_in_license";
    if (!license.isSwitchedOn) return "switched_off";
    return "not_connected";
  }

  /** The organization's half of the offer: the hosted service, and not an enterprise plan. */
  private async switchOffered(organizationId: string): Promise<boolean> {
    if (!this.peers.isSaas()) return false;
    return !(await this.peers.isEnterprisePlan(organizationId));
  }

  /** Asked on the hosted service only: a self-hosted install's offer is its judge and license. */
  private async isHostedOff(input: { projectId: string; organizationId: string }) {
    if (!this.peers.isSaas()) return false;
    return this.peers.isHostedOff(input);
  }

  /** A project deleted between the permission check and this read is a handled not-found. */
  private async organizationOf(projectId: string): Promise<string> {
    const organizationId = await this.peers.findOrganizationId(projectId);
    if (!organizationId) throw new ProjectNotFoundError();
    return organizationId;
  }
}
