/**
 * Whether a project may run Instant Evals: its own decision model, or else the plan, flag, license
 * (main #8416) or switch is the product decision, a judge for the organization the operational
 * one; rollout is per PROJECT.
 * @see modules/instant-eval/specs/instant-eval-opt-in.feature
 */

import { INSTANT_EVALS_FLAG, type InstantEvalUnreleasedAs } from "@langwatch/instant-eval-contract";

import type { InstantEvalJudgeChannel } from "../channels/instant-eval-judging.channel.ts";

/** The feature-flag peer, narrowed to the one question this service asks. */
export interface InstantEvalFlagReader {
  isEnabled(
    flagKey: string,
    target: { kind: "project"; projectId: string; organizationId?: string },
  ): Promise<boolean>;
}

/** The project peer, narrowed to the one lookup a rollout rule needs. */
export interface InstantEvalProjectReader {
  findOrganizationId(projectId: string): Promise<string | undefined>;
}

/** The organization peer, narrowed to its Instant Evals consent. */
export interface InstantEvalOptInReader {
  isOptedIn(organizationId: string): Promise<boolean>;
}

/** The entitlement peer, narrowed to whether the organization is on an enterprise plan. */
export interface InstantEvalPlanReader {
  isEnterprisePlan(organizationId: string): Promise<boolean>;
}

/** Whether LangWatch switched its hosted model off for the organization, whatever else says. */
export interface InstantEvalHostedSwitchReader {
  isHostedOff(input: { projectId: string; organizationId: string }): Promise<boolean>;
}

/** Whether the project's Instant Evals column is its own decision model, ready to run. */
export interface InstantEvalOwnModelReader {
  runsOnOwnModel(input: { projectId: string }): Promise<boolean>;
}

export class InstantEvalAccessService {
  private readonly flags: InstantEvalFlagReader;
  private readonly projects: InstantEvalProjectReader;
  private readonly judgesThroughConnect: boolean;
  private readonly optIns: InstantEvalOptInReader;
  private readonly isJudgeConfigured: () => boolean;
  private readonly judge: Pick<InstantEvalJudgeChannel, "isAvailableForOrganization">;
  private readonly hostedPlans: InstantEvalPlanReader | null;
  private readonly ownModels: InstantEvalOwnModelReader | null;
  private readonly hostedSwitch: InstantEvalHostedSwitchReader;

  private constructor(options: {
    flags: InstantEvalFlagReader;
    projects: InstantEvalProjectReader;
    judgesThroughConnect: boolean;
    optIns: InstantEvalOptInReader;
    isJudgeConfigured: () => boolean;
    judge: Pick<InstantEvalJudgeChannel, "isAvailableForOrganization">;
    hostedPlans: InstantEvalPlanReader | null;
    ownModels: InstantEvalOwnModelReader | null;
    hostedSwitch: InstantEvalHostedSwitchReader;
  }) {
    this.flags = options.flags;
    this.projects = options.projects;
    this.judgesThroughConnect = options.judgesThroughConnect;
    this.optIns = options.optIns;
    this.isJudgeConfigured = options.isJudgeConfigured;
    this.judge = options.judge;
    this.hostedPlans = options.hostedPlans;
    this.ownModels = options.ownModels;
    this.hostedSwitch = options.hostedSwitch;
  }

  static create({
    flags,
    projects,
    judgesThroughConnect = false,
    optIns,
    isJudgeConfigured,
    judge = {},
    hostedPlans,
    ownModels = null,
    hostedSwitch,
  }: {
    flags: InstantEvalFlagReader;
    projects: InstantEvalProjectReader;
    /**
     * A self-hosted install judging through LangWatch: there only the license that names hosted
     * judging, left on by an admin, releases them, whatever the flag says.
     */
    judgesThroughConnect?: boolean;
    /** The organization's own switch: what releases a regular one on the hosted service only. */
    optIns: InstantEvalOptInReader;
    /** Reads the deployment's own configuration, injected so a test states it. */
    isJudgeConfigured: () => boolean;
    /** The judge, where it judges for some organizations and not others. */
    judge?: Pick<InstantEvalJudgeChannel, "isAvailableForOrganization">;
    /**
     * The plan on the hosted service, null on a self-hosted install: required, so a forgotten
     * wiring fails to compile instead of falling back to the self-hosted rule.
     */
    hostedPlans: InstantEvalPlanReader | null;
    /**
     * A project on its own decision model may judge whatever the release says: its key, its bill.
     * The resolver answers "own" only under the own-model flag with a usable key (ADR-182).
     */
    ownModels?: InstantEvalOwnModelReader | null;
    /** Required, so a forgotten wiring fails to compile instead of reaching the hosted model. */
    hostedSwitch: InstantEvalHostedSwitchReader;
  }): InstantEvalAccessService {
    return new InstantEvalAccessService({
      flags,
      projects,
      judgesThroughConnect,
      optIns,
      isJudgeConfigured,
      judge,
      hostedPlans,
      ownModels,
      hostedSwitch,
    });
  }

  /**
   * The product decision alone, whatever the deployment configured: a
   * released project with no judge still gets the "can't run right now"
   * popover, while an unreleased one is never offered a judgement at all.
   */
  async isReleased({ projectId }: { projectId: string }): Promise<boolean> {
    if (await this.runsOnOwnModel(projectId)) return true;
    return this.isHostedReleased({ projectId });
  }

  /** Whether LangWatch's own model is released, which an own decision model never decides. */
  async isHostedReleased({ projectId }: { projectId: string }): Promise<boolean> {
    const organizationId = await this.projects.findOrganizationId(projectId);
    return this.releasedFor({ projectId, organizationId });
  }

  /** An organization the judge does not judge for sees the functions unavailable, not skipped. */
  async isEnabled({ projectId }: { projectId: string }): Promise<boolean> {
    // An own model needs neither LangWatch's classifier nor its license.
    if (await this.runsOnOwnModel(projectId)) return true;
    if (!this.isJudgeConfigured()) return false;
    const organizationId = await this.projects.findOrganizationId(projectId);
    if (
      organizationId !== undefined &&
      this.judge.isAvailableForOrganization &&
      !(await this.judge.isAvailableForOrganization(organizationId))
    ) {
      return false;
    }
    return this.releasedFor({ projectId, organizationId });
  }

  /**
   * Who could release Instant Evals to a project they are not released to, read as releasedFor
   * reads it: LangWatch's hosted switch, then the deployment, then the plan.
   */
  async unreleasedAs({ projectId }: { projectId: string }): Promise<InstantEvalUnreleasedAs> {
    const organizationId = await this.projects.findOrganizationId(projectId);
    if (
      organizationId !== undefined &&
      (await this.hostedSwitch.isHostedOff({ projectId, organizationId }))
    ) {
      return "hosted_off";
    }
    if (!this.hostedPlans) return "self_hosted";
    if (organizationId !== undefined && (await this.hostedPlans.isEnterprisePlan(organizationId))) {
      return "enterprise";
    }
    return "self_serve";
  }

  /**
   * Never where LangWatch switched hosted off. Hosted: the flag for an enterprise organization, its
   * own switch otherwise, so a switch thrown before an upgrade no longer counts. Judging through
   * Connect: the license alone, never the flag. Elsewhere, a checkout with its own key, the flag.
   */
  private async releasedFor({
    projectId,
    organizationId,
  }: {
    projectId: string;
    organizationId: string | undefined;
  }): Promise<boolean> {
    if (
      organizationId !== undefined &&
      (await this.hostedSwitch.isHostedOff({ projectId, organizationId }))
    ) {
      return false;
    }
    if (this.hostedPlans) {
      if (organizationId === undefined) return false;
      if (await this.hostedPlans.isEnterprisePlan(organizationId)) {
        return this.isFlagged({ projectId, organizationId });
      }
      return this.optIns.isOptedIn(organizationId);
    }
    if (this.judgesThroughConnect) {
      return organizationId === undefined ? false : this.isLicensed(organizationId);
    }
    return this.isFlagged({ projectId, organizationId });
  }

  private async runsOnOwnModel(projectId: string): Promise<boolean> {
    return this.ownModels ? this.ownModels.runsOnOwnModel({ projectId }) : false;
  }

  private isFlagged({
    projectId,
    organizationId,
  }: {
    projectId: string;
    organizationId: string | undefined;
  }): Promise<boolean> {
    return this.flags.isEnabled(INSTANT_EVALS_FLAG, {
      kind: "project",
      projectId,
      ...(organizationId === undefined ? {} : { organizationId }),
    });
  }

  /** The judge's own per-organization answer is the license's: named, and not switched off. */
  private async isLicensed(organizationId: string): Promise<boolean> {
    if (!this.judge.isAvailableForOrganization) return false;
    return this.judge.isAvailableForOrganization(organizationId);
  }
}
