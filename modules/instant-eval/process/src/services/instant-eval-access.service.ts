/**
 * Whether a project may run Instant Evals: its own decision model, or else the flag or license
 * (main #8416) is the product decision, a judge for the organization the operational one, and on
 * the hosted service the free allowance or something to charge pays for it; rollout is per PROJECT.
 * @see modules/instant-eval/specs/instant-eval-opt-in.feature
 */

import { INSTANT_EVALS_FLAG } from "@langwatch/instant-eval-contract";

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

/**
 * Whether the organization may run on LangWatch's model: on a paid plan, or on a free plan within
 * its free allowance (ADR-174 decision 12).
 */
export interface InstantEvalPayerReader {
  mayRun(organizationId: string): Promise<boolean>;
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
  private readonly isJudgeConfigured: () => boolean;
  private readonly judge: Pick<InstantEvalJudgeChannel, "isAvailableForOrganization">;
  private readonly hostedPayers: InstantEvalPayerReader | null;
  private readonly ownModels: InstantEvalOwnModelReader | null;
  private readonly hostedSwitch: InstantEvalHostedSwitchReader;

  private constructor(options: {
    flags: InstantEvalFlagReader;
    projects: InstantEvalProjectReader;
    judgesThroughConnect: boolean;
    isJudgeConfigured: () => boolean;
    judge: Pick<InstantEvalJudgeChannel, "isAvailableForOrganization">;
    hostedPayers: InstantEvalPayerReader | null;
    ownModels: InstantEvalOwnModelReader | null;
    hostedSwitch: InstantEvalHostedSwitchReader;
  }) {
    this.flags = options.flags;
    this.projects = options.projects;
    this.judgesThroughConnect = options.judgesThroughConnect;
    this.isJudgeConfigured = options.isJudgeConfigured;
    this.judge = options.judge;
    this.hostedPayers = options.hostedPayers;
    this.ownModels = options.ownModels;
    this.hostedSwitch = options.hostedSwitch;
  }

  static create({
    flags,
    projects,
    judgesThroughConnect = false,
    isJudgeConfigured,
    judge = {},
    hostedPayers,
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
    /** Reads the deployment's own configuration, injected so a test states it. */
    isJudgeConfigured: () => boolean;
    /** The judge, where it judges for some organizations and not others. */
    judge?: Pick<InstantEvalJudgeChannel, "isAvailableForOrganization">;
    /**
     * Who pays on the hosted service, null on a self-hosted install: required, so a forgotten
     * wiring fails to compile instead of falling back to the self-hosted rule.
     */
    hostedPayers: InstantEvalPayerReader | null;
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
      isJudgeConfigured,
      judge,
      hostedPayers,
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
    // A free plan past its dollar stays enabled: the run budget refuses its next run with the
    // amounts, while past runs and judged-query reads keep working (ADR-174 decision 12).
    return this.releasedFor({ projectId, organizationId });
  }

  /**
   * Released to LangWatch's model on the hosted service, on a free plan past its free dollar, so
   * its next judgement would be refused; an own decision model pays with its own key.
   */
  async isPaymentRequired({ projectId }: { projectId: string }): Promise<boolean> {
    if (!this.hostedPayers) return false;
    if (await this.runsOnOwnModel(projectId)) return false;
    const organizationId = await this.projects.findOrganizationId(projectId);
    if (!(await this.releasedFor({ projectId, organizationId }))) return false;
    return this.isUnpaid(organizationId);
  }

  /** Asked on the hosted service only; a self-hosted install's licence is its payment. */
  private async isUnpaid(organizationId: string | undefined): Promise<boolean> {
    if (!this.hostedPayers || organizationId === undefined) return false;
    return !(await this.hostedPayers.mayRun(organizationId));
  }

  /**
   * Never where LangWatch switched hosted off. Hosted: the flag, the launch gate for every plan
   * (the run budget asks about paying). Judging through Connect: the license alone, never the flag.
   * Elsewhere, a checkout with its own key, the flag.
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
    if (this.hostedPayers) {
      if (organizationId === undefined) return false;
      return this.isFlagged({ projectId, organizationId });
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
