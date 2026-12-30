/**
 * The monitor application over memory repositories, for a test that wants the
 * real decisions and none of the datastores. An operation the test did not
 * stub refuses by name rather than answering undefined; ports are recording doubles.
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type {
  DataPrivacyApi,
  PiiCheckTerms,
  PiiEvaluationAccess,
} from "@langwatch/data-privacy-contract";
import {
  EvaluatorNotFoundError,
  evaluatorSchema,
  type Evaluator,
  type EvaluatorApi,
  type EvaluatorField,
  type EvaluatorWithFields,
} from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { NotificationService } from "@langwatch/notification-contract";
import { ResourceScope } from "@langwatch/process";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";

import type { MonitorChannels } from "../../channels/monitor.channels.ts";
import { MemoryMonitorRepository } from "../../repositories/memory/memory.monitor.repository.ts";
import type { MonitorRepositories } from "../../repositories/monitor.repositories.ts";
import { MonitorModule } from "../monitor.app.ts";

type MonitorTestSetup = Parameters<typeof MonitorModule.create>[0];

function evaluatorRow(input: {
  id: string;
  projectId: string;
  workflowId?: string | null;
  config?: unknown;
}): Evaluator {
  return evaluatorSchema.parse({
    id: input.id,
    projectId: input.projectId,
    name: "Quality",
    slug: "quality",
    type: "evaluator",
    config: input.config ?? {},
    workflowId: input.workflowId ?? null,
    copiedFromEvaluatorId: null,
    archivedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

/** The evaluators a project holds, named by id. */
export class FakeMonitorEvaluators {
  readonly archived: { id: string; projectId: string }[] = [];
  #known = new Set<string>();

  #configs: Readonly<Record<string, unknown>>;

  constructor(known: readonly string[] = ["evaluator_1"], configs: Record<string, unknown> = {}) {
    this.#known = new Set(known);
    this.#configs = configs;
  }

  async getById(input: { id: string; projectId: string }): Promise<Evaluator> {
    if (!this.#known.has(input.id)) throw new EvaluatorNotFoundError(input.id);

    return evaluatorRow({ ...input, config: this.#configs[input.id] });
  }

  async findById(input: { id: string; projectId: string }): Promise<Evaluator | undefined> {
    return this.#known.has(input.id) ? this.getById(input) : undefined;
  }

  /** Evaluators that read named inputs: their type and the input fields they declare. */
  readonly withInputs: Record<string, { type: "workflow" | "code"; fields: EvaluatorField[] }> = {};

  async findByIdWithFields(input: {
    id: string;
    projectId: string;
  }): Promise<EvaluatorWithFields | undefined> {
    const row = await this.findById(input);
    if (!row) return undefined;
    const declared = this.withInputs[input.id];

    return {
      ...row,
      ...(declared ? { type: declared.type } : {}),
      fields: declared?.fields ?? [],
      outputFields: [],
    };
  }

  /** Config each evaluator holds at a deploy label, as `labelled[evaluatorId][label]`. */
  readonly labelled: Record<string, Record<string, unknown>> = {};

  /** The workflow each evaluator holds at a deploy label, as `labelledWorkflows[id][label]`. */
  readonly labelledWorkflows: Record<string, Record<string, string>> = {};

  /** Each version read asked for, as `[evaluatorId, label]`. */
  readonly versionReads: [string, string | null][] = [];

  async atLabelOrLatest(input: { evaluator: Evaluator; label: string | null }): Promise<Evaluator> {
    const { label } = input;
    this.versionReads.push([input.evaluator.id, label]);
    const config = label === null ? undefined : this.labelled[input.evaluator.id]?.[label];
    const workflowId =
      label === null ? undefined : this.labelledWorkflows[input.evaluator.id]?.[label];
    if (config === undefined && workflowId === undefined) return input.evaluator;

    return evaluatorSchema.parse({
      ...input.evaluator,
      ...(config === undefined ? {} : { config }),
      ...(workflowId === undefined ? {} : { type: "workflow", workflowId }),
    });
  }

  /** The evaluators that detected PII before that had a price; none unless a test says so. */
  readonly detectedPii = new Set<string>();

  async detectedPiiBeforePayer({ evaluatorId }: { evaluatorId: string }): Promise<boolean> {
    return this.detectedPii.has(evaluatorId);
  }

  async archive(input: { id: string; projectId: string }): Promise<Evaluator> {
    this.archived.push(input);

    return evaluatorRow(input);
  }
}

/**
 * The operator's settings-recovery rollback switch, off until a test turns it on or breaks it,
 * and release_online_evaluations_editor, off until a test turns it on.
 */
export class FakeRecoverySwitch {
  recoveryDisabled = false;
  onlineEvaluationsEditor = false;
  unreadable = false;

  async isEnabled(flagKey: string): Promise<boolean> {
    if (this.unreadable) throw new Error("flag store unreachable");
    if (flagKey === "release_online_evaluations_editor") {
      return this.onlineEvaluationsEditor;
    }

    return flagKey === "ops_evaluator_settings_recovery_disabled" && this.recoveryDisabled;
  }
}

/** The evaluator copy and the workflow clean-up, recording what they were asked and answered. */
export class FakeMonitorReplication {
  readonly copies: { evaluatorId: string; sourceProjectId: string; targetProjectId: string }[] = [];
  readonly deletedWorkflows: { workflowId: string; projectId: string }[] = [];

  constructor(private readonly answer: { id: string; workflowId: string | null }) {}

  async copy(input: {
    evaluatorId: string;
    projectId: string;
    sourceProjectId: string;
  }): Promise<Evaluator> {
    this.copies.push({
      evaluatorId: input.evaluatorId,
      sourceProjectId: input.sourceProjectId,
      targetProjectId: input.projectId,
    });

    return evaluatorRow({
      id: this.answer.id,
      projectId: input.projectId,
      workflowId: this.answer.workflowId,
    });
  }

  async deleteUncommitted(input: { workflowId: string; projectId: string }): Promise<void> {
    this.deletedWorkflows.push(input);
  }
}

export function createMonitorTestRepositories(
  repository = MemoryMonitorRepository.create(),
): MonitorRepositories {
  return { monitors: repository };
}

export function createMonitorTestApp(
  input: Readonly<{
    repositories?: MonitorRepositories;
    permissions?: AuthzApi;
    evaluators?: FakeMonitorEvaluators;
    /** The real evaluator module, in place of the evaluators double, for version reads. */
    evaluatorApi?: EvaluatorApi;
    recoverySwitch?: FakeRecoverySwitch;
    replication?: FakeMonitorReplication;
    publicBaseUrl?: string;
    /** Cloud, where the move holds a project until its editor flag is on; absent, self-hosted. */
    isSaas?: boolean;
    projects?: ProjectApi;
    users?: UserApi;
    notifications?: NotificationService;
    /** Describes a statement; absent, every describe refuses by name. */
    analytics?: AnalyticsApi;
    modelProviders?: ModelProviderApi;
    /** What an estimate quoted a moment ago; nothing when absent. */
    estimates?: MonitorChannels["estimates"];
    /** Whether the plan includes PII detection; absent, it does. */
    piiAccess?: () => PiiEvaluationAccess;
    /** The terms its PII checks run under; absent, the price is accepted. */
    piiTerms?: () => PiiCheckTerms["terms"];
    /** Replaces the reads above for what a test asks data privacy itself. */
    privacy?: Partial<DataPrivacyApi>;
  }> = {},
): MonitorModule {
  const evaluators = input.evaluators ?? new FakeMonitorEvaluators();
  const recoverySwitch = input.recoverySwitch ?? new FakeRecoverySwitch();
  const replication =
    input.replication ?? new FakeMonitorReplication({ id: "evaluator_copy", workflowId: null });

  return MonitorModule.create({
    repositories: input.repositories ?? createMonitorTestRepositories(),
    channels: {
      estimates: input.estimates ?? { findCachedOnlineEvaluationCosts: async () => [] },
    },
    config: {
      publicBaseUrl: input.publicBaseUrl ?? "https://app.langwatch.test",
      isSaas: input.isSaas ?? false,
    },
    dependencies: {
      permissions:
        input.permissions ?? createApiFixture<AuthzApi>({ hasProjectPermission: async () => true }),
      evaluators:
        input.evaluatorApi ??
        createApiFixture<EvaluatorApi>({
          getById: (scope) => evaluators.getById(scope),
          findById: (scope) => evaluators.findById(scope),
          findByIdWithFields: (scope) => evaluators.findByIdWithFields(scope),
          atLabelOrLatest: (pinned) => evaluators.atLabelOrLatest(pinned),
          detectedPiiBeforePayer: (scope) => evaluators.detectedPiiBeforePayer(scope),
          archive: (scope) => evaluators.archive(scope),
          copy: (copy) => replication.copy(copy),
        }),
      featureFlags: createApiFixture<FeatureFlagApi>({
        isEnabled: (flagKey) => recoverySwitch.isEnabled(flagKey),
        resolveEnabledState: async (flagKey) =>
          recoverySwitch.isEnabled(flagKey).then(
            (on) => (on ? "on" : "off"),
            () => "unreadable",
          ),
      }),
      workflows: createApiFixture<WorkflowApi>({
        deleteUncommitted: (reference) => replication.deleteUncommitted(reference),
      }),
      projects:
        input.projects ??
        createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
      users: input.users ?? createApiFixture<UserApi>({ getProfiles: async () => [] }),
      notifications: input.notifications ?? createApiFixture<NotificationService>(),
      analytics: input.analytics ?? createApiFixture<AnalyticsApi>(),
      modelProviders: input.modelProviders ?? createApiFixture<ModelProviderApi>(),
      privacy: createApiFixture<DataPrivacyApi>({
        getPiiEvaluationAccess: async () => input.piiAccess?.() ?? { kind: "available" },
        getPiiCheckTerms: async () => ({
          terms: input.piiTerms?.() ?? { kind: "charged", by: "checks_price", since: 0 },
          monthlyMaximumNanoUsd: null,
          usedNanoUsd: 0,
          pausedUntil: null,
        }),
        ...input.privacy,
      }),
    },
    resources: new ResourceScope(),
    secrets: createApiFixture<MonitorTestSetup["secrets"]>(),
  });
}
