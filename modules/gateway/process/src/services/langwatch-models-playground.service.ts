/**
 * One Models Playground run: one paid-only call through the models door under the project's
 * managed key, timed, answered with the door's own cost. Spec:
 * modules/gateway/specs/langwatch-models-playground.feature; why: ADR-276.
 */
import { MODEL_CREDITS_FLAG } from "@langwatch/enterprise-billing-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import {
  type GatewayBudgetCheckInput,
  type GatewayBudgetCheckResult,
  findKeylessBudgetBlocks,
  type GatewayBlockedBudget,
  LangwatchModelsPlaygroundNotEnabledError,
  LangwatchModelsRunRefusedError,
  PLAYGROUND_TEXT_REFUSED,
  type PlaygroundRunInput,
  type PlaygroundRunResult,
} from "@langwatch/gateway-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import { ProjectNotFoundError } from "@langwatch/project-contract";

import type { GatewayModelsOrgLimitRepository } from "../repositories/gateway-models-org-limit.repository.ts";
import { langwatchModelsKeyIdFor } from "../rules/gateway-config-wire.rules.ts";
import { settleBefore } from "../rules/gateway-deadline.rules.ts";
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
/** A precheck that has not answered by then lets the run go ahead (ADR-276 decision 8). */
const PRECHECK_TIMEOUT_MS = 2_000;

type LangwatchModelsPlaygroundCollaborators = Readonly<{
  door: Pick<LangwatchModelsDoorService, "answer">;
  managedKeys: LangwatchModelsManagedKeys;
  /** The organisation and team the project's spend is debited against, or undefined. */
  projects: Readonly<{
    findSpendAttribution(input: {
      projectId: string;
    }): Promise<{ organizationId: string; teamId: string } | undefined>;
  }>;
  featureFlags: Pick<FeatureFlagApi, "isEnabled">;
  /** The gateway's own budget check, the one an API call is refused by (ADR-276 decision 8). */
  budgets: Readonly<{
    checkBudget(input: GatewayBudgetCheckInput): Promise<GatewayBudgetCheckResult>;
  }>;
  /** The organisation's LangWatch models request limit per minute; 0 turns it off. */
  modelsOrgLimit: Readonly<{
    requestsPerMinute: number;
    counter: Pick<GatewayModelsOrgLimitRepository, "count">;
  }>;
  /** How long the request count and the budget check may take; defaults to 2 s. */
  precheckTimeoutMs?: number;
  logger?: Logger;
  /** The Playground runs on LangWatch cloud only (ADR-276 decision 6). */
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
  readonly #logger: Logger;

  private constructor(private readonly collaborators: LangwatchModelsPlaygroundCollaborators) {
    this.#now = collaborators.now ?? (() => performance.now());
    this.#logger = collaborators.logger ?? createLogger("langwatch:gateway:models-playground");
  }

  /** Refused off Cloud, with a flag off, over the limit or a budget; else the door's answer. */
  async run(input: PlaygroundRunInput): Promise<PlaygroundRunResult> {
    const { door, managedKeys, projects, isSaas } = this.collaborators;
    if (!isSaas) throw new LangwatchModelsPlaygroundNotEnabledError();
    const attribution = await projects.findSpendAttribution({ projectId: input.projectId });
    if (!attribution) throw new ProjectNotFoundError();
    const { organizationId, teamId } = attribution;
    if (!(await this.isReleased({ organizationId }))) {
      throw new LangwatchModelsPlaygroundNotEnabledError();
    }
    const key = await managedKeys.ensureForProjectInternal({
      id: langwatchModelsKeyIdFor(input.projectId),
      organizationId,
      projectId: input.projectId,
    });
    await this.refuseOverModelsOrgLimit({ organizationId });
    await this.refuseOverBudget({ organizationId, teamId, projectId: input.projectId, key });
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
      const { isTextRefused } = answered;
      if (code === PAID_ONLY_REFUSAL_CODE) throw new LangwatchModelsPlaygroundNotEnabledError();
      const usage = answered.body.usage;
      throw new LangwatchModelsRunRefusedError({
        code,
        status: answered.status,
        message,
        ...runMetaOf({ costUsd: usage?.cost_usd, isTextRefused }),
      });
    }
    const read = playgroundAnswerOf({ input, body: answered.body, latencyMs });
    if (read.outcome === "answered") return read.result;
    throw unreadableAnswer({ costUsd: read.costUsd, isTextRefused: answered.isTextRefused });
  }

  /** The request limit before the budgets, as the gateway; a store outage never refuses a run. */
  private async refuseOverModelsOrgLimit({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<void> {
    const { requestsPerMinute, counter } = this.collaborators.modelsOrgLimit;
    if (requestsPerMinute <= 0) return;
    const decision = await this.#withinDeadline(
      counter.count({ organizationId, requests: requestsPerMinute, seconds: 60 }),
    ).catch((error: unknown) => {
      this.#logger.warn({ error, organizationId }, "playground request limit could not be counted");
      return { allowed: true };
    });
    if (!decision.allowed) throw modelsOrgLimitRefusalOf({ requestsPerMinute });
  }

  /** A check that cannot run does not refuse, as the gateway's precheck; the ledger meters. */
  private async refuseOverBudget({
    organizationId,
    teamId,
    projectId,
    key,
  }: {
    organizationId: string;
    teamId: string;
    projectId: string;
    key: { id: string };
  }): Promise<void> {
    const checked = await this.#withinDeadline(
      this.collaborators.budgets.checkBudget({
        organizationId,
        teamId,
        projectId,
        virtualKeyId: key.id,
        principalUserId: null,
        providerKey: null,
        projectedCostUsd: 0,
      }),
    ).catch((error: unknown) => {
      this.#logger.warn({ error, organizationId, projectId }, "playground budget check failed");
      return undefined;
    });
    const [blocked] = checked ? findKeylessBudgetBlocks(checked) : [];
    if (blocked) throw budgetRefusalOf(blocked);
  }

  /** Rejects once the precheck deadline passes: a store that never answers cannot stall a run. */
  #withinDeadline<T>(work: Promise<T>): Promise<T> {
    const timeoutMs = this.collaborators.precheckTimeoutMs ?? PRECHECK_TIMEOUT_MS;
    return settleBefore({ work, signal: AbortSignal.timeout(timeoutMs) });
  }

  /** Both release flags: the models API, and credits so a run is never free (ADR-276 d3). */
  private async isReleased({ organizationId }: { organizationId: string }): Promise<boolean> {
    const target = { kind: "organization" as const, organizationId };
    const [modelsApi, credits] = await Promise.all([
      this.collaborators.featureFlags.isEnabled(LANGWATCH_MODELS_RELEASE_FLAG, target),
      this.collaborators.featureFlags.isEnabled(MODEL_CREDITS_FLAG, target),
    ]);
    return modelsApi && credits;
  }
}

type RunMeta = Readonly<{ costUsd: number | undefined; isTextRefused: true | undefined }>;

/** What the page tells of a run without an answer: its charge, and whether the model refused. */
function runMetaOf({ costUsd, isTextRefused }: RunMeta): { meta?: Record<string, unknown> } {
  const meta = {
    ...(costUsd === undefined ? {} : { costUsd }),
    ...(isTextRefused ? { reason: PLAYGROUND_TEXT_REFUSED } : {}),
  };
  return Object.keys(meta).length > 0 ? { meta } : {};
}

/** A charged 200 the page cannot read: the door's own incomplete code, naming what was charged. */
function unreadableAnswer(run: RunMeta): LangwatchModelsRunRefusedError {
  return new LangwatchModelsRunRefusedError({
    code: "model_call_incomplete",
    status: 422,
    message: "LangWatch models could not finish this run; its cost shows what it was charged",
    ...runMetaOf(run),
  });
}

/** The gateway's 402 for a spent blocking budget, in its words and meta (pipeline/budget.go). */
function budgetRefusalOf(blocked: GatewayBlockedBudget): LangwatchModelsRunRefusedError {
  return new LangwatchModelsRunRefusedError({
    code: "budget_exceeded",
    status: 402,
    message:
      `The ${blocked.scope} spending limit (per ${blocked.window}) for this request has been ` +
      "reached. Contact your LangWatch admin to raise it. Nothing was charged",
    meta: {
      budget_id: blocked.budgetId,
      budget_scope: blocked.scope,
      budget_window: blocked.window,
    },
  });
}

/** The gateway's 429 once an organisation is over its LangWatch models limit. */
function modelsOrgLimitRefusalOf({
  requestsPerMinute,
}: {
  requestsPerMinute: number;
}): LangwatchModelsRunRefusedError {
  return new LangwatchModelsRunRefusedError({
    code: "rate_limited",
    status: 429,
    message: `Your organization is over its LangWatch models limit of ${requestsPerMinute} requests per minute; retry after a short wait. Nothing was charged`,
  });
}
