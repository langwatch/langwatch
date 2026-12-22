/**
 * org.online_evaluations (ADR-202): each online evaluation's configuration, read through
 * monitor's, model provider's and feature flag's `*Api` (§3), for the approved organization only.
 * Spec: modules/staff-access/specs/staff-access-functions-online-evaluations.feature
 */
import { pMapLimited } from "@langwatch/eventing";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { MonitorApi, MonitorWithEvaluator } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import {
  StaffFunctionNotFoundError,
  type STAFF_ACCESS_ONLINE_EVALUATION_FUNCTIONS,
  type StaffAccessFunctionInput,
  type StaffAccessFunctionOutput,
} from "@langwatch/staff-access-contract";

import {
  pageInputOf,
  pageOf,
  PROJECT_READS_IN_FLIGHT,
  type StaffAccessFunctionRuns,
} from "../rules/staff-access-function.rules.ts";
import {
  engineReadOf,
  fallbackModelSourceOf,
  maskedModel,
  onlineEvaluationRowOf,
  settingsModelOf,
  type OnlineEvaluationRow,
} from "../rules/staff-access-online-evaluation-config.rules.ts";

/** The flag that moves a project's online evaluations onto the editor's runtime (ADR-239). */
const EDITOR_FLAG = "release_online_evaluations_editor";
/** The operator's switch that stops a run recovering settings from the saved evaluator. */
const RECOVERY_OFF_FLAG = "ops_evaluator_settings_recovery_disabled";
/** The feature an LLM judge with no model of its own resolves (model feature registry). */
const JUDGE_FEATURE_KEY = "evaluator.create_default";
const NAME = "org.online_evaluations";

type OnlineEvaluationConfigDeps = Readonly<{
  projects: Pick<ProjectApi, "listIdsByOrganization">;
  monitors: Pick<MonitorApi, "list">;
  featureFlags: Pick<FeatureFlagApi, "isEnabled">;
  modelProviders: Pick<ModelProviderApi, "findResolvedDefault">;
}>;

type ProjectMonitors = Readonly<{ projectId: string; monitors: MonitorWithEvaluator[] }>;

export class StaffAccessOnlineEvaluationConfigReadsService {
  readonly reads: StaffAccessFunctionRuns<keyof typeof STAFF_ACCESS_ONLINE_EVALUATION_FUNCTIONS>;

  private constructor(private readonly deps: OnlineEvaluationConfigDeps) {
    this.reads = { [NAME]: (call) => this.onlineEvaluations(call) };
  }

  static create(deps: OnlineEvaluationConfigDeps): StaffAccessOnlineEvaluationConfigReadsService {
    return new StaffAccessOnlineEvaluationConfigReadsService(deps);
  }

  /** Pages the monitors first, so the flag and the default model are read for the page only. */
  private async onlineEvaluations({
    input,
    organizationId,
  }: {
    input: StaffAccessFunctionInput<typeof NAME>;
    organizationId: string;
  }): Promise<StaffAccessFunctionOutput<typeof NAME>> {
    const owned = await this.deps.projects.listIdsByOrganization({ organizationId });
    if (input.projectId !== undefined && !owned.includes(input.projectId)) {
      throw new StaffFunctionNotFoundError();
    }
    const projectIds = input.projectId === undefined ? owned : [input.projectId];
    const read = await this.monitorsOf({ projectIds });
    const monitorIds = new Map(
      read.map(({ projectId, monitors }) => [projectId, new Set(monitors.map((m) => m.id))]),
    );
    const page = pageOf({
      rows: read.flatMap(({ monitors }) => monitors),
      keyOf: (monitor) => `${monitor.projectId}/${monitor.id}`,
      name: NAME,
      ...pageInputOf(input),
    });
    const pageProjects = [...new Set(page.items.map((monitor) => monitor.projectId))];
    const recoveryDisabled = await this.recoveryDisabled();
    const [flags, defaults] = await Promise.all([
      this.flagsOf({ projectIds: pageProjects, organizationId }),
      this.judgeDefaultsOf({ monitors: page.items, recoveryDisabled }),
    ]);
    const items = page.items.map((monitor) =>
      onlineEvaluationRowOf({
        monitor,
        monitorIds: monitorIds.get(monitor.projectId) ?? new Set(),
        editorFlagOn: flags.get(monitor.projectId) === true,
        model: modelOf({
          monitor,
          recoveryDisabled,
          projectDefault: defaults.get(monitor.projectId) ?? null,
        }),
      }),
    );
    return { ...page, items };
  }

  /** Each project's monitors; one the store answers under another project is never shown. */
  private async monitorsOf({ projectIds }: { projectIds: string[] }): Promise<ProjectMonitors[]> {
    const byProject = new Map<string, MonitorWithEvaluator[]>();
    await pMapLimited({
      items: projectIds,
      concurrency: PROJECT_READS_IN_FLIGHT,
      fn: async (projectId) => {
        const monitors = await this.deps.monitors.list({ projectId });
        byProject.set(
          projectId,
          monitors.filter((monitor) => monitor.projectId === projectId),
        );
      },
    });
    return projectIds.map((projectId) => ({ projectId, monitors: byProject.get(projectId) ?? [] }));
  }

  /** The switch as the run reads it; a flag that cannot be read leaves recovery on. */
  private async recoveryDisabled(): Promise<boolean> {
    try {
      return await this.deps.featureFlags.isEnabled(RECOVERY_OFF_FLAG, { kind: "system" });
    } catch {
      return false;
    }
  }

  private async flagsOf({
    projectIds,
    organizationId,
  }: {
    projectIds: string[];
    organizationId: string;
  }): Promise<Map<string, boolean>> {
    const flags = new Map<string, boolean>();
    await pMapLimited({
      items: projectIds,
      concurrency: PROJECT_READS_IN_FLIGHT,
      fn: async (projectId) => {
        flags.set(
          projectId,
          await this.deps.featureFlags.isEnabled(EDITOR_FLAG, {
            kind: "project",
            projectId,
            organizationId,
          }),
        );
      },
    });
    return flags;
  }

  /** The judge default of each project whose page holds an LLM judge naming no model. */
  private async judgeDefaultsOf({
    monitors,
    recoveryDisabled,
  }: {
    monitors: readonly MonitorWithEvaluator[];
    recoveryDisabled: boolean;
  }): Promise<Map<string, string | null>> {
    const projectIds = [
      ...new Set(
        monitors
          .filter((monitor) => settingsModelOf({ monitor, recoveryDisabled }).model === null)
          .filter(
            (monitor) => fallbackModelSourceOf(engineReadOf(monitor).engine) === "project_default",
          )
          .map((monitor) => monitor.projectId),
      ),
    ];
    const defaults = new Map<string, string | null>();
    await pMapLimited({
      items: projectIds,
      concurrency: PROJECT_READS_IN_FLIGHT,
      fn: async (projectId) => {
        const resolved = await this.deps.modelProviders.findResolvedDefault({
          projectId,
          featureKey: JUDGE_FEATURE_KEY,
        });
        defaults.set(projectId, resolved?.model ?? null);
      },
    });
    return defaults;
  }
}

function modelOf({
  monitor,
  recoveryDisabled,
  projectDefault,
}: {
  monitor: MonitorWithEvaluator;
  recoveryDisabled: boolean;
  projectDefault: string | null;
}): Pick<OnlineEvaluationRow, "model" | "provider" | "modelSource"> {
  const own = settingsModelOf({ monitor, recoveryDisabled }).model;
  if (own !== null) return { ...maskedModel(own), modelSource: "evaluator" };
  const modelSource = fallbackModelSourceOf(engineReadOf(monitor).engine);
  if (modelSource === "project_default" && projectDefault !== null) {
    return { ...maskedModel(projectDefault), modelSource };
  }
  return { model: null, provider: null, modelSource };
}
