/**
 * Turns evaluator templates on: every pick is checked first (the template exists, its span is
 * named, its query saves), then each becomes an evaluator recording the template and an online
 * evaluation running it with the defaults. ADR-265.
 * @see modules/monitor/specs/online-evaluation-templates.feature
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import {
  fillTemplateQuery,
  newEvaluatorId,
  templateEvaluatorWriteOf,
  type EvaluatorApi,
  type EvaluatorTemplate,
  type TemplateJudgeModels,
} from "@langwatch/evaluator-contract";
import {
  defaultChatModelOf,
  LANGWATCH_WRITTEN_MODEL_ID,
  ModelNotConfiguredError,
  toSelectableProvider,
  withModelWarnings,
  type ModelProviderApi,
  type ModelSaveWarning,
} from "@langwatch/model-provider-contract";
import {
  MonitorQueryInvalidError,
  MonitorTemplateNeedsSpanError,
  MonitorTemplatesNotEnabledError,
  TEMPLATE_DAILY_CAP_USD,
  TEMPLATE_END_RULE,
  TEMPLATE_SPAN_NAME_DAYS,
  type Monitor,
  type MonitorAppliedTemplates,
  type MonitorApplyTemplatesInput,
  type MonitorCreateInput,
  type MonitorDescribeQueryInput,
  type MonitorQueryDescription,
  type MonitorTemplateSpanNames,
  type MonitorTemplatesPreview,
} from "@langwatch/monitor-contract";
import { createLogger } from "@langwatch/observability";

const logger = createLogger("langwatch:monitor:templates");

/** The default model setting a template's LLM judge starts from, as the editor's does. */
const JUDGE_MODEL_FEATURE = {
  featureKey: "evaluator.create_default",
  role: "DEFAULT",
  featureDisplayName: "New evaluator model",
} as const;
/** The most names the span pick offers. */
const SPAN_NAME_LIMIT = 25;
/** The most `(n)` suffixes tried for a free name before the plain name is sent and refused. */
const NAME_ATTEMPTS = 20;

const SPAN_NAMES_SQL = `SELECT SpanName AS name, count() AS count
FROM spans
WHERE StartTime >= subtractDays(now(), ${TEMPLATE_SPAN_NAME_DAYS})
  AND SpanAttributes['langwatch.span.type'] = 'tool'
GROUP BY SpanName
ORDER BY count DESC
LIMIT ${SPAN_NAME_LIMIT}`;

type MonitorTemplateServiceOptions = Readonly<{
  evaluators: Pick<EvaluatorApi, "getTemplate" | "create" | "archive">;
  analytics: Pick<
    AnalyticsApi,
    "resolveApiKeyRunCaller" | "resolveProjectProtections" | "executeLangWatchQL"
  >;
  modelProviders: Pick<
    ModelProviderApi,
    "findResolvedDefault" | "listForProjectWithServedModels" | "checkModelsForSave"
  >;
  isEnabled: (projectId: string) => Promise<boolean>;
  describe: (input: MonitorDescribeQueryInput) => Promise<MonitorQueryDescription>;
  isNameAvailable: (input: { projectId: string; name: string }) => Promise<{ available: boolean }>;
  createMonitor: (input: MonitorCreateInput) => Promise<Monitor>;
  deleteMonitor: (input: { id: string; projectId: string }) => Promise<unknown>;
}>;

/** One pick, checked: the template, its filled query and the evaluator fields it writes. */
type CheckedPick = Readonly<{
  template: EvaluatorTemplate;
  query: string;
}>;

/** A template judged by its query alone calls no model, so it needs no cap. */
function capOf(template: EvaluatorTemplate): Readonly<{ dailyCapUsd: number | null }> {
  return { dailyCapUsd: template.judge.engine === "query" ? null : TEMPLATE_DAILY_CAP_USD };
}

export class MonitorTemplateService {
  static create(options: MonitorTemplateServiceOptions): MonitorTemplateService {
    return new MonitorTemplateService(options);
  }

  private constructor(private readonly options: MonitorTemplateServiceOptions) {}

  async previewTemplates(input: MonitorApplyTemplatesInput): Promise<MonitorTemplatesPreview> {
    const checked = await this.#checkAll(input);
    await this.#checkNamedModels({ input, checked });
    await this.#judgeModels({ input, checked });
    return {
      names: checked.map(({ template }) => template.name),
      dailyCapUsd: checked.reduce(
        (sum, { template }) => sum + (capOf(template).dailyCapUsd ?? 0),
        0,
      ),
    };
  }

  async applyTemplates(input: MonitorApplyTemplatesInput): Promise<MonitorAppliedTemplates> {
    const checked = await this.#checkAll(input);
    const warnings = await this.#checkNamedModels({ input, checked });
    const models = await this.#judgeModels({ input, checked });
    const created: MonitorAppliedTemplates["created"] = [];
    try {
      for (const pick of checked) {
        created.push(await this.#turnOn({ input, pick, models }));
      }
    } catch (error) {
      await this.#undo({ projectId: input.projectId, created });
      throw error;
    }
    return withModelWarnings({ answer: { created }, warnings });
  }

  /** Refuses a model the request names for its picks when the provider shut it down. */
  async #checkNamedModels({
    input,
    checked,
  }: {
    input: MonitorApplyTemplatesInput;
    checked: readonly CheckedPick[];
  }): Promise<ModelSaveWarning[]> {
    const engines = new Set(checked.map(({ template }) => template.judge.engine));
    const models = [
      ...(engines.has("llm_judge") ? [input.models?.llmJudge] : []),
      ...(engines.has("decision") ? [input.models?.decision] : []),
    ].filter((model) => model !== undefined);
    if (models.length === 0) return [];
    const { projectId } = input;
    return this.options.modelProviders.checkModelsForSave({ projectId, models, savedModels: [] });
  }

  /** The models the picks are judged by. */
  async #judgeModels({
    input,
    checked,
  }: {
    input: MonitorApplyTemplatesInput;
    checked: readonly CheckedPick[];
  }): Promise<TemplateJudgeModels> {
    const callsLlm = checked.some(({ template }) => template.judge.engine === "llm_judge");
    return {
      // Asked for only when a pick calls it, so a project with no provider turns on the others.
      llmJudge:
        input.models?.llmJudge ?? (callsLlm ? await this.#llmJudgeModel(input.projectId) : ""),
      decision: input.models?.decision ?? LANGWATCH_WRITTEN_MODEL_ID,
    };
  }

  /** A model the project's own providers answer; refused when it has none, before any write. */
  async #llmJudgeModel(projectId: string): Promise<string> {
    const [resolved, providers] = await Promise.all([
      this.options.modelProviders.findResolvedDefault({
        projectId,
        featureKey: JUDGE_MODEL_FEATURE.featureKey,
      }),
      this.options.modelProviders.listForProjectWithServedModels({ projectId }),
    ]);
    const start = defaultChatModelOf({
      resolved: resolved?.model,
      providers: providers.map(toSelectableProvider),
    });
    if (start.status === "none") {
      throw new ModelNotConfiguredError({ ...JUDGE_MODEL_FEATURE, projectId });
    }
    return start.model;
  }

  /** A refused batch leaves nothing behind: what it turned on before the refusal is undone. */
  async #undo({
    projectId,
    created,
  }: {
    projectId: string;
    created: MonitorAppliedTemplates["created"];
  }): Promise<void> {
    for (const item of created) {
      await this.options
        .deleteMonitor({ id: item.monitorId, projectId })
        .catch((error: unknown) =>
          logger.warn({ monitorId: item.monitorId, error }, "Could not undo a template's monitor"),
        );
      await this.options.evaluators
        .archive({ id: item.evaluatorId, projectId })
        .catch((error: unknown) =>
          logger.warn(
            { evaluatorId: item.evaluatorId, error },
            "Could not undo a template's evaluator",
          ),
        );
    }
  }

  /**
   * The tool span names the project sent lately, read as the project: names only, no content.
   * A failed read is an error, so the editor offers Retry rather than claiming none were sent.
   */
  async findSpanNames(input: { projectId: string }): Promise<MonitorTemplateSpanNames> {
    if (!(await this.options.isEnabled(input.projectId))) {
      throw new MonitorTemplatesNotEnabledError();
    }
    const [project, protections] = await Promise.all([
      this.options.analytics.resolveApiKeyRunCaller({ projectId: input.projectId }),
      this.options.analytics.resolveProjectProtections({ projectId: input.projectId }),
    ]);
    const result = await this.options.analytics.executeLangWatchQL({
      project,
      protections,
      sql: SPAN_NAMES_SQL,
    });
    const names = result.rows.flatMap((row) =>
      typeof row.name === "string" && row.name.length > 0
        ? [{ name: row.name, count: Number(row.count ?? 0) }]
        : [],
    );
    return { names };
  }

  /** Every pick checked before anything is written. */
  async #checkAll(input: MonitorApplyTemplatesInput): Promise<CheckedPick[]> {
    if (!(await this.options.isEnabled(input.projectId))) {
      throw new MonitorTemplatesNotEnabledError();
    }
    const checked: CheckedPick[] = [];
    for (const pick of input.templates) {
      checked.push(await this.#check({ projectId: input.projectId, pick }));
    }
    return checked;
  }

  async #check({
    projectId,
    pick,
  }: {
    projectId: string;
    pick: MonitorApplyTemplatesInput["templates"][number];
  }): Promise<CheckedPick> {
    const template = await this.options.evaluators.getTemplate({ templateId: pick.templateId });
    const filled = fillTemplateQuery({ template, span: pick.span });
    if (filled.kind === "needs_span") throw new MonitorTemplateNeedsSpanError(template.id);
    const { query } = filled;
    const description = await this.options.describe({
      projectId,
      level: template.level,
      query,
      ...(template.level === "conversation" ? { endRule: TEMPLATE_END_RULE } : {}),
    });
    if (!description.valid) throw new MonitorQueryInvalidError(description.issues);
    return { template, query };
  }

  async #turnOn({
    input,
    pick,
    models,
  }: {
    input: MonitorApplyTemplatesInput;
    pick: CheckedPick;
    models: TemplateJudgeModels;
  }): Promise<MonitorAppliedTemplates["created"][number]> {
    const { template, query } = pick;
    const write = templateEvaluatorWriteOf({ template, models });
    const name = await this.#freeName({ projectId: input.projectId, name: template.name });
    const evaluator = await this.options.evaluators.create({
      id: newEvaluatorId(),
      projectId: input.projectId,
      name,
      type: write.type,
      config: write.config,
      ...(write.failOn ? { failOn: write.failOn } : {}),
      ...(write.decisionAsks ? { decisionAsks: write.decisionAsks } : {}),
      template: { id: template.id, version: template.version },
      ...(input.actorId ? { caller: { type: "user" as const, id: input.actorId } } : {}),
    });
    try {
      const monitor = await this.options.createMonitor({
        projectId: input.projectId,
        name,
        checkType: write.type === "code" ? `code/${evaluator.id}` : write.evaluatorType,
        preconditions: [],
        parameters: {},
        sample: 1,
        enabled: true,
        executionMode: "ON_MESSAGE",
        evaluatorId: evaluator.id,
        level: template.level,
        query,
        endRule: template.level === "conversation" ? TEMPLATE_END_RULE : null,
        schedule: null,
        ...capOf(template),
        actorId: input.actorId ?? null,
      });
      return {
        templateId: template.id,
        monitorId: monitor.id,
        evaluatorId: evaluator.id,
        name: monitor.name,
      };
    } catch (error) {
      await this.options.evaluators
        .archive({ id: evaluator.id, projectId: input.projectId })
        .catch((archiveError: unknown) =>
          logger.warn(
            { evaluatorId: evaluator.id, error: archiveError },
            "Could not archive the evaluator of a template that failed to turn on",
          ),
        );
      throw error;
    }
  }

  /** The template's name, or with ` (2)` and up when the project already has one by it. */
  async #freeName({ projectId, name }: { projectId: string; name: string }): Promise<string> {
    for (let attempt = 1; attempt <= NAME_ATTEMPTS; attempt += 1) {
      const candidate = attempt === 1 ? name : `${name} (${attempt})`;
      if ((await this.options.isNameAvailable({ projectId, name: candidate })).available) {
        return candidate;
      }
    }
    return name;
  }
}
