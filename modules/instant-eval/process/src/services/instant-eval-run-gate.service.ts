/**
 * Whether a caller may reach a project's runs: judging needs Instant Evals enabled, while reading
 * a past run only needs them released, so an organization past its free allowance keeps its
 * history.
 * @see modules/instant-eval/specs/instant-eval-opt-in.feature
 */

import type { LangWatchQLRunCaller } from "@langwatch/analytics-contract";
import {
  type InstantEvalActor,
  InstantEvalNotEnabledError,
} from "@langwatch/instant-eval-contract";

import { getInstantEvalQueryCapability } from "../rules/instant-eval-query-capability.rules.ts";
import { instantEvalRefusalOf } from "../rules/instant-eval-refusal.rules.ts";

/** The access and tenant reads the gate is made of, each one question wide. */
export interface InstantEvalRunGatePeers {
  /** Whether this project may run Instant Evals at all. */
  isEnabled(input: { projectId: string }): Promise<boolean>;
  /** Whether the flag alone is on for this project, whatever judge the deployment has. */
  isReleased(input: { projectId: string }): Promise<boolean>;
  /** Released to LangWatch's model, past the free allowance with nothing to charge. */
  isPaymentRequired(input: { projectId: string }): Promise<boolean>;
  /** Whether this deployment provisioned a LangWatchQL identity at all. */
  isQueryIdentityAvailable(): boolean;
  /**
   * Whether the project's tenant is mapped for the restricted identity, mapping it first when
   * not. False means a statement would read zero rows, so the run is refused instead.
   */
  ensureQueryTenant(input: { projectId: string }): Promise<boolean>;
  /** The restricted tenant identity and protections this asker runs as. */
  resolveCaller(input: {
    projectId: string;
    actor: InstantEvalActor;
  }): Promise<LangWatchQLRunCaller>;
}

/** What the caller wants: to judge (a new run or its estimate) or to read what was judged. */
export type InstantEvalRunPurpose = "judge" | "read";

export class InstantEvalRunGateService {
  private constructor(private readonly peers: InstantEvalRunGatePeers) {}

  static create(peers: InstantEvalRunGatePeers): InstantEvalRunGateService {
    return new InstantEvalRunGateService(peers);
  }

  /** Refuses for payment, a missing judge or the release; a read is never refused for payment. */
  async assertAllowed(projectId: string, purpose: InstantEvalRunPurpose): Promise<void> {
    if (await this.peers.isEnabled({ projectId })) return;
    const isPaymentRequired = await this.peers.isPaymentRequired({ projectId });
    if (isPaymentRequired && purpose === "read") return;
    const isReleased = await this.peers.isReleased({ projectId });
    throw new (instantEvalRefusalOf({ isPaymentRequired, isReleased }))();
  }

  /** The tenant's own capability and protections, or the gate's refusal. */
  async callerOrRefuse({
    projectId,
    actor,
    purpose,
  }: {
    projectId: string;
    actor: InstantEvalActor;
    purpose: InstantEvalRunPurpose;
  }): Promise<LangWatchQLRunCaller> {
    await this.assertAllowed(projectId, purpose);
    const resolved = await this.peers.resolveCaller({ projectId, actor });
    const project = getInstantEvalQueryCapability({
      project: { id: resolved.project.id, lwqlKey: resolved.project.lwqlKey || null },
      hasDeploymentIdentity: this.peers.isQueryIdentityAvailable(),
    });
    // An unmapped tenant reads zero rows with no error, so it is refused, never run empty.
    if (!(await this.peers.ensureQueryTenant({ projectId: project.id }))) {
      throw new InstantEvalNotEnabledError();
    }

    return { project, protections: resolved.protections };
  }
}
