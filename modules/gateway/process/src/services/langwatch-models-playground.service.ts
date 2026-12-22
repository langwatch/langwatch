/**
 * One Models Playground run: one paid-only call through the models door under the project's
 * managed key, timed, answered with the door's own cost. Spec:
 * modules/gateway/specs/langwatch-models-playground.feature; why: ADR-272.
 */
import { MODEL_CREDITS_FLAG } from "@langwatch/enterprise-billing-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  LangwatchModelsPlaygroundNotEnabledError,
  LangwatchModelsRunRefusedError,
  type PlaygroundRunInput,
  type PlaygroundRunResult,
} from "@langwatch/gateway-contract";
import { type ProjectApi, ProjectNotFoundError } from "@langwatch/project-contract";

import { langwatchModelsKeyIdFor } from "../rules/gateway-config-wire.rules.ts";
import {
  playgroundAnswerOf,
  playgroundDoorCallOf,
} from "../rules/langwatch-models-playground-wire.rules.ts";
import {
  LANGWATCH_MODELS_RELEASE_FLAG,
  type LangwatchModelsManagedKeys,
} from "./langwatch-models-door-key.service.ts";
import type { LangwatchModelsDoorService } from "./langwatch-models-door.service.ts";

const PAID_ONLY_REFUSAL_CODE = "models_playground_not_enabled";

type LangwatchModelsPlaygroundCollaborators = Readonly<{
  door: Pick<LangwatchModelsDoorService, "answer">;
  managedKeys: LangwatchModelsManagedKeys;
  projects: Pick<ProjectApi, "findOrganizationId">;
  featureFlags: Pick<FeatureFlagApi, "isEnabled">;
  /** The Playground runs on LangWatch cloud only (ADR-272 decision 6). */
  isSaas: boolean;
  /** A monotonic clock in milliseconds, for the run's latency. */
  now?: () => number;
}>;

export class LangwatchModelsPlaygroundService {
  static create(
    collaborators: LangwatchModelsPlaygroundCollaborators,
  ): LangwatchModelsPlaygroundService {
    return new LangwatchModelsPlaygroundService(collaborators);
  }

  readonly #now: () => number;

  private constructor(private readonly collaborators: LangwatchModelsPlaygroundCollaborators) {
    this.#now = collaborators.now ?? (() => performance.now());
  }

  /** Refused off Cloud or with a flag off; otherwise the door's answer or its refusal. */
  async run(input: PlaygroundRunInput): Promise<PlaygroundRunResult> {
    const { door, managedKeys, projects, isSaas } = this.collaborators;
    if (!isSaas) throw new LangwatchModelsPlaygroundNotEnabledError();
    const organizationId = await projects.findOrganizationId(input.projectId);
    if (!organizationId) throw new ProjectNotFoundError();
    if (!(await this.isReleased({ organizationId }))) {
      throw new LangwatchModelsPlaygroundNotEnabledError();
    }
    const key = await managedKeys.ensureForProjectInternal({
      id: langwatchModelsKeyIdFor(input.projectId),
      organizationId,
      projectId: input.projectId,
    });
    const call = playgroundDoorCallOf(input);
    const raw = JSON.stringify({
      virtual_key_id: key.id,
      organization_id: organizationId,
      project_id: input.projectId,
      payload: call.payload,
    });
    const startedAt = this.#now();
    const answered = await door.answer({ operation: call.operation, raw, paidOnly: true });
    const latencyMs = Math.max(0, this.#now() - startedAt);
    if (answered.status !== 200) {
      const { code, message } = answered.body.error;
      if (code === PAID_ONLY_REFUSAL_CODE) throw new LangwatchModelsPlaygroundNotEnabledError();
      const usage = answered.body.usage;
      throw new LangwatchModelsRunRefusedError({
        code,
        status: answered.status,
        message,
        ...(usage ? { meta: { costUsd: usage.cost_usd } } : {}),
      });
    }
    const read = playgroundAnswerOf({ input, body: answered.body, latencyMs });
    if (read.outcome === "answered") return read.result;
    throw unreadableAnswer({ costUsd: read.costUsd });
  }

  /** Both release flags: the models API, and credits so a run is never free (ADR-272 d3). */
  private async isReleased({ organizationId }: { organizationId: string }): Promise<boolean> {
    const target = { kind: "organization" as const, organizationId };
    const [modelsApi, credits] = await Promise.all([
      this.collaborators.featureFlags.isEnabled(LANGWATCH_MODELS_RELEASE_FLAG, target),
      this.collaborators.featureFlags.isEnabled(MODEL_CREDITS_FLAG, target),
    ]);
    return modelsApi && credits;
  }
}

/** A charged 200 the page cannot read: the door's own incomplete code, naming what was charged. */
function unreadableAnswer({
  costUsd,
}: {
  costUsd: number | undefined;
}): LangwatchModelsRunRefusedError {
  return new LangwatchModelsRunRefusedError({
    code: "model_call_incomplete",
    status: 422,
    message: "LangWatch models could not finish this run; its cost shows what it was charged",
    ...(costUsd === undefined ? {} : { meta: { costUsd } }),
  });
}
