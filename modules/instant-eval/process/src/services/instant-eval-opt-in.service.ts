/**
 * What the refusal popover offers a project that may not judge: on the hosted service a paid plan
 * past the free allowance, else a word with us; a self-hosted install its judge and
 * licence's reason (main #8416). The old switch's `instantEvalsEnabled*` columns are not read.
 * @see modules/instant-eval/specs/instant-eval-opt-in.feature
 */

import type { ConnectServiceState } from "@langwatch/enterprise-licensing-contract";
import type {
  InstantEvalOptInAccess,
  InstantEvalOptInOffer,
  SelfHostedInstantEvalOffer,
  SelfHostedJudgeAccess,
} from "@langwatch/instant-eval-contract";
import { ProjectNotFoundError } from "@langwatch/project-contract";

import type { InstantEvalJudgeRoute } from "../rules/instant-eval-judge-choice.rules.ts";
/** The peers the offer asks, each narrowed to one question. */
export interface InstantEvalOptInPeers {
  findOrganizationId(projectId: string): Promise<string | undefined>;
  /** Whether this is the hosted service; a self-hosted install is never asked to pay. */
  isSaas(): boolean;
  /** Where the deployment's judge runs; asked on a self-hosted install only. */
  judgeRoute(): Promise<InstantEvalJudgeRoute>;
  /** Whether the organization's license names Instant Evals, and whether an admin left them on. */
  licenseStateOf(organizationId: string): Promise<ConnectServiceState>;
  isReleased(input: { projectId: string }): Promise<boolean>;
  isHostedReleased(input: { projectId: string }): Promise<boolean>;
  /** Released to LangWatch's model, but past the free allowance with nothing to charge. */
  isPaymentRequired(input: { projectId: string }): Promise<boolean>;
}

export class InstantEvalOptInService {
  private constructor(private readonly peers: InstantEvalOptInPeers) {}

  static create({ peers }: { peers: InstantEvalOptInPeers }): InstantEvalOptInService {
    return new InstantEvalOptInService(peers);
  }

  /**
   * Whether a run may start, and what the popover offers when it may not; the same for every
   * member, since nobody switches Instant Evals on. A free plan past its dollar stays released
   * and is offered a paid plan.
   */
  async getAccess({ projectId }: { projectId: string }): Promise<InstantEvalOptInAccess> {
    const organizationId = await this.organizationOf(projectId);
    const [isReleased, hostedReleased, isPaymentRequired, viaConnect] = await Promise.all([
      this.peers.isReleased({ projectId }),
      this.peers.isHostedReleased({ projectId }),
      this.peers.isPaymentRequired({ projectId }),
      this.judgesThroughConnect(),
    ]);
    const offer = isPaymentRequired ? "payment_required" : await this.offerFor(organizationId);
    // A free plan past its dollar stays released: its next run is refused by the budget with the
    // amounts, and the offer lets the search bar say why a sentence was searched instead.
    return { released: isReleased, hostedReleased, offer, viaConnect };
  }

  /** A self-hosted install judging through LangWatch: "can't run" then names its two hosts. */
  private async judgesThroughConnect(): Promise<boolean> {
    if (this.peers.isSaas()) return false;
    return (await this.peers.judgeRoute()) === "connect";
  }

  /**
   * Off the hosted service, the reason from the judge and licence. On it, a word with us: the
   * project is not released yet, or LangWatch switched its hosted model off, where the popover asks
   * for an own model and LangWatch Instant (preview) is not listed. Read where it is not released.
   */
  private async offerFor(organizationId: string): Promise<InstantEvalOptInOffer> {
    if (!this.peers.isSaas()) return this.selfHostedOffer(organizationId);
    return "contact_us";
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

  /** A project deleted between the permission check and this read is a handled not-found. */
  private async organizationOf(projectId: string): Promise<string> {
    const organizationId = await this.peers.findOrganizationId(projectId);
    if (!organizationId) throw new ProjectNotFoundError();
    return organizationId;
  }
}
