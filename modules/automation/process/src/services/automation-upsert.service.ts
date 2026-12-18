/** The authoring drawer's save: refuse a bad draft, persist its secrets, write its row. */
import {
  AutomationTraceFilterInvalidError,
  GraphAlertChannelUnsupportedError,
  GraphAlertSeverityRequiredError,
  GraphAlertThresholdRequiredError,
  hasActionableTriggerFilters,
  InvalidActionParamsError,
  MissingAnnotatorError,
  NotificationDeliveryError,
  NOTIFY_TRIGGER_ACTIONS,
  ReportChannelUnsupportedError,
  TriggerAction,
  TriggerFiltersRequiredError,
  TriggerKindImmutableError,
  TriggerQueryUnavailableError,
  type AutomationAction,
  type AutomationApiUpsertInput,
  type AutomationAuthor,
  type Trigger,
} from "@langwatch/automation-contract";
import { isDispatchError } from "@langwatch/eventing";
import { HandledError } from "@langwatch/handled-error";
import { generate as ksuid } from "@langwatch/ksuid";
import { z } from "zod";

import type {
  AutomationProviderSecrets,
  AutomationTraceFilterCompiler,
} from "../app/automation.app.ts";
import type { AutomationSlackConnectionService } from "../features/slack/services/automation-slack-connection.service.ts";
import {
  namesEmailRecipients,
  validateEmailRecipientFormats,
} from "../rules/automation-authoring.rules.ts";
import { automationRowFor, TRIGGER_KSUID_RESOURCE } from "../rules/automation-row.rules.ts";
import { assertLabelRemovalNamesEvaluation } from "../rules/trigger-label.rules.ts";
import {
  assertQueryStandsAlone,
  normaliseStatedQuery,
} from "../rules/trigger-query-condition.rules.ts";
import {
  assertNoFollowUpWithoutQuery,
  assertPersistActionHasSource,
  assertValueAlertKeepsACondition,
} from "../rules/trigger-query-save.rules.ts";
import { readValueAlertRule } from "../rules/value-alert.rules.ts";
import { assertKeptWebhookSecretsStayWithTheirDestination } from "../rules/webhook-kept-secrets.rules.ts";
import { AutomationRowWriterService } from "./automation-row-writer.service.ts";
import type { AutomationRulesService } from "./automation-rules.service.ts";
import type { AutomationService } from "./automation.service.ts";
import type { TriggerFilterValidationService } from "./trigger-filter-validation.service.ts";
import type {
  TriggerQueryBatch,
  TriggerQueryColumns,
  TriggerQueryPlanner,
} from "./trigger-query.service.ts";

/** What a save reaches. */
interface AutomationUpsertCollaborators {
  automation: AutomationService;
  rules: AutomationRulesService;
  providers: AutomationProviderSecrets;
  slackConnections: AutomationSlackConnectionService;
  traceFilters: AutomationTraceFilterCompiler;
  filterValidation: Pick<TriggerFilterValidationService, "assertWritable">;
  /** Plans a save's query; absent, a save that states one is refused as unavailable. */
  queries?: TriggerQueryPlanner;
}

/** A save with a query, refused for nothing left but its writes (follow-up-actions.feature). */
export type PlannedQuerySave = Readonly<{
  input: AutomationApiUpsertInput;
  columns: TriggerQueryColumns;
  rule: Record<string, unknown>;
  parsedActionParams: Record<string, unknown>;
  /** A replaced row's stored params, read at planning: a create's kept secrets come from them. */
  replacedActionParams?: unknown;
}>;

/** What an update that states `query: null` writes: the query-born columns cleared. */
const CLEARED_QUERY = { query: null, matchPlan: null, monitorId: null, queryMigration: null };

const jsonObjectSchema = z.record(z.string(), z.unknown());

export class AutomationUpsertService {
  static create(collaborators: AutomationUpsertCollaborators): AutomationUpsertService {
    return new AutomationUpsertService(collaborators);
  }

  private readonly rows: AutomationRowWriterService;

  private constructor(private readonly collaborators: AutomationUpsertCollaborators) {
    this.rows = AutomationRowWriterService.create(collaborators);
  }

  /**
   * The authoring drawer's save: one row of any of the three kinds, answered unredacted.
   * Graph alerts and reports use their own SSOT builders to stay byte-identical to the
   * dashboard path, since drift silently breaks whichever writer loses.
   */
  async save(args: {
    input: AutomationApiUpsertInput;
    author: AutomationAuthor;
  }): Promise<Trigger> {
    const { input, author } = args;
    const query = normaliseStatedQuery(input.query);
    if (query) {
      const planned = await this.planQuerySave({ input, query });
      return this.writeQuerySave({ planned, author });
    }
    assertNoFollowUpWithoutQuery(input);
    const isGraphAlert = !!input.customGraphId;
    const isReport = !isGraphAlert && !!input.report;
    const parsedActionParams = await this.validateDraft({ input, isGraphAlert, isReport });
    const filterQuery = this.normalizeFilterQuery(input);

    // A trace automation must say which traces it is about. Checked after the
    // query is normalised, so a whitespace-only query counts as absent exactly
    // as it does everywhere else. Graph alerts and reports are exempt: an
    // alert's condition is its threshold and a report's is its schedule.
    const isTraceAutomation = !isGraphAlert && !isReport;
    const saysWhichTraces = filterQuery !== null || hasActionableTriggerFilters(input.filters);

    if (isTraceAutomation && !saysWhichTraces) throw new TriggerFiltersRequiredError();
    // Only a trace automation stores its structured conditions, when no query supersedes them.
    if (isTraceAutomation && filterQuery === null) {
      await this.collaborators.filterValidation.assertWritable({
        projectId: input.projectId,
        filters: input.filters,
      });
    }

    // A refused save must not leave a Slack connection behind, so it is refused first.
    const clearsQuery = await this.clearsStoredQuery({ input, query });
    const actionParams = await this.persistedActionParams({ input, author, parsedActionParams });
    const data = automationRowFor({
      input,
      actionParams,
      filterQuery,
      isGraphAlert,
      isReport,
      id: input.triggerId ?? ksuid(TRIGGER_KSUID_RESOURCE).toString(),
    });
    const trigger = await this.rows.write({
      input,
      data: clearsQuery ? { ...data, ...CLEARED_QUERY } : data,
      isGraphAlert,
    });

    if (isReport && input.report) {
      // Wire the report onto the calendar scheduler (ADR-044): its trigger id is
      // the scheduler targetId; the wake nudges every pod's loop.
      await this.collaborators.automation.syncReportSchedule({
        projectId: input.projectId,
        triggerId: trigger.id,
        cron: input.report.schedule.cron,
        timezone: input.report.schedule.timezone,
      });
    } else {
      // Editing a report into a trace automation or a graph alert must retire
      // its calendar entry, or the scheduled job keeps waking forever and the
      // handler reloads a row it can no longer parse. Idempotent.
      await this.collaborators.automation.removeReportSchedule({
        projectId: input.projectId,
        triggerId: trigger.id,
      });
    }

    await this.collaborators.automation.invalidate(input.projectId);

    return trigger;
  }

  /**
   * Everything a save with a query is refused for, before anything is written: the draft, the
   * query standing alone, the plan with its caps and monitor, and the value rule.
   */
  async planQuerySave({
    input,
    query,
    batch,
    replaces,
  }: {
    input: AutomationApiUpsertInput;
    query: string;
    batch?: TriggerQueryBatch;
    /** A row of the same project this create replaces, whose kept webhook secrets it takes. */
    replaces?: string;
  }): Promise<PlannedQuerySave> {
    const { queries } = this.collaborators;
    if (!queries) throw new TriggerQueryUnavailableError();
    assertQueryStandsAlone({
      filterQuery: input.filterQuery,
      filters: input.filters,
      customGraphId: input.customGraphId,
      report: input.report,
    });
    const parsedActionParams = await this.validateDraft({
      input,
      isGraphAlert: false,
      isReport: false,
    });
    const columns = await queries.planFor({
      projectId: input.projectId,
      query,
      monitorId: input.monitorId ?? null,
      triggerId: input.triggerId ?? null,
      batch,
    });
    const stored = input.triggerId
      ? await this.collaborators.automation.findById({
          triggerId: input.triggerId,
          projectId: input.projectId,
        })
      : null;
    const replaced =
      !input.triggerId && replaces
        ? await this.collaborators.automation.findById({
            triggerId: replaces,
            projectId: input.projectId,
          })
        : null;
    const replacedActionParams =
      replaced?.action === input.action ? replaced.actionParams : undefined;
    // The query's shape decides the kind, and a kind is fixed once the automation exists.
    if (stored && stored.triggerKind !== columns.triggerKind) {
      throw new TriggerKindImmutableError(stored.triggerKind.toLowerCase());
    }
    assertLabelRemovalNamesEvaluation({
      action: input.action,
      actionParams: parsedActionParams,
      matchPlan: columns.matchPlan,
      monitorId: columns.monitorId,
    });
    // Checked here, not at the write, so a set refused for one action writes none of them.
    assertKeptWebhookSecretsStayWithTheirDestination({
      incoming: input.action === TriggerAction.SEND_WEBHOOK ? parsedActionParams : undefined,
      existing: stored?.actionParams ?? replacedActionParams,
    });
    const rule = readValueAlertRule({
      isValue: columns.matchPlan.shape === "value",
      action: input.action,
      stated: input.valueAlert,
      stored: stored?.actionParams,
    });
    return { input, columns, rule, parsedActionParams, replacedActionParams };
  }

  /** An update stating query null, or omitting it over a stored one, drops the query columns;
   * a graphless value alert's query is its only condition, so dropping it is refused. */
  private async clearsStoredQuery({
    input,
    query,
  }: {
    input: AutomationApiUpsertInput;
    query: string | null | undefined;
  }): Promise<boolean> {
    if (!input.triggerId) return false;
    const stored = await this.collaborators.automation.findById({
      triggerId: input.triggerId,
      projectId: input.projectId,
    });
    if (query === undefined && (stored?.query ?? null) === null) return false;
    if (stored) assertValueAlertKeepsACondition(stored);
    return true;
  }

  /** Writes a planned query save: delivery persisted, the rule beside it, the plan's columns. */
  async writeQuerySave({
    planned,
    author,
  }: {
    planned: PlannedQuerySave;
    author: AutomationAuthor;
  }): Promise<Trigger> {
    const { input, columns, rule, parsedActionParams, replacedActionParams } = planned;
    const delivery = await this.persistedActionParams({
      input,
      author,
      parsedActionParams,
      replacedActionParams,
    });
    const row = automationRowFor({
      input,
      actionParams: { ...delivery, ...rule },
      filterQuery: null,
      isGraphAlert: false,
      isReport: false,
      id: input.triggerId ?? ksuid(TRIGGER_KSUID_RESOURCE).toString(),
    });
    const data = {
      ...row,
      ...columns,
      filters: {},
      filterQuery: null,
      customGraphId: null,
      queryMigration: null,
    };
    const trigger = await this.rows.write({
      input,
      data,
      isGraphAlert: false,
      pinsImmediate: columns.triggerKind === "ALERT",
    });
    await this.collaborators.automation.removeReportSchedule({
      projectId: input.projectId,
      triggerId: trigger.id,
    });
    await this.collaborators.automation.invalidate(input.projectId);
    return trigger;
  }

  /** The draft's params as the provider persists them, stamped with a queue's creator. */
  private async persistedActionParams({
    input,
    author,
    parsedActionParams,
    replacedActionParams,
  }: {
    input: AutomationApiUpsertInput;
    author: AutomationAuthor;
    parsedActionParams: Record<string, unknown>;
    replacedActionParams?: unknown;
  }): Promise<Record<string, unknown>> {
    // Provider persist hooks (ADR-041 / ADR-040 §3): encrypt the secrets and
    // resolve the "keep what is there" sentinels against the saved row.
    const loadExisting = async () =>
      input.triggerId
        ? (
            await this.collaborators.automation.findById({
              triggerId: input.triggerId,
              projectId: input.projectId,
            })
          )?.actionParams
        : replacedActionParams;
    const storedActionParams = await this.collaborators.providers.persistActionParamsFor(
      input.action,
      {
        incoming: await this.connectSlackParams({
          action: input.action,
          projectId: input.projectId,
          actorId: author.id,
          actionParams: parsedActionParams,
        }),
        loadExisting,
      },
    );

    // Annotation-queue dispatch attributes queue items to a user and skips the
    // action when `createdByUserId` is absent. The drawer's provider slice does
    // not carry it, so it is stamped from the caller here - an edit would
    // otherwise strip it and disable dispatch for the automation.
    return input.action === TriggerAction.ADD_TO_ANNOTATION_QUEUE
      ? { ...(storedActionParams as Record<string, unknown>), createdByUserId: author.id }
      : { ...(storedActionParams as Record<string, unknown>) };
  }

  /** Everything a save is refused for before a single secret is encrypted. */
  private async validateDraft(args: {
    input: AutomationApiUpsertInput;
    isGraphAlert: boolean;
    isReport: boolean;
  }): Promise<Record<string, unknown>> {
    const { input, isGraphAlert, isReport } = args;

    try {
      this.collaborators.automation.validateTemplateDraft(input.templates);

      if (isGraphAlert) {
        await assertGraphAlertDraft({ input, rules: this.collaborators.rules });
      }

      // A report sends a rendered notification on a schedule - notify channels
      // only, like alerts.
      if (
        isReport &&
        input.action !== TriggerAction.SEND_EMAIL &&
        input.action !== TriggerAction.SEND_SLACK_MESSAGE
      ) {
        throw new ReportChannelUnsupportedError();
      }

      // The provider registry's per-action schema is the authoritative shape.
      // The contract's own schema accepts the union for the wire format; this
      // pass narrows by action, so a SEND_EMAIL save cannot store a dataset
      // configuration and ADD_TO_DATASET cannot persist an empty datasetId.
      const perAction = this.collaborators.providers.actionParamsSchemaFor(input.action);
      // A Slack row not yet migrated, saved without its secret retyped, keeps the
      // stored one, which the connect step then moves into a connection.
      const parsed = perAction.safeParse(
        input.action === TriggerAction.SEND_SLACK_MESSAGE && input.triggerId
          ? this.collaborators.slackConnections.withKeptLegacySlackSecret({
              actionParams: jsonObjectSchema.parse(input.actionParams),
              stored: (
                await this.collaborators.automation.findById({
                  triggerId: input.triggerId,
                  projectId: input.projectId,
                })
              )?.actionParams,
            })
          : input.actionParams,
      );

      if (!parsed.success) {
        throw new InvalidActionParamsError(
          `Invalid actionParams for ${input.action}: ${parsed.error.issues[0]?.message ?? "validation failed"}`,
          input.action,
        );
      }

      if (namesEmailRecipients(input)) {
        validateEmailRecipientFormats(input.actionParams.members ?? []);
      }

      // Slack webhook and bot-channel presence are enforced by the per-action
      // schema above. The bot-token check, which must allow "kept" on edit,
      // runs in the provider's persist hook: it needs the saved row.
      const queueWithoutAnnotators =
        input.action === TriggerAction.ADD_TO_ANNOTATION_QUEUE &&
        (input.actionParams.annotators?.length ?? 0) === 0;

      if (queueWithoutAnnotators) throw new MissingAnnotatorError();
      assertPersistActionHasSource({
        action: input.action,
        actionParams: input.actionParams,
        query: input.query,
      });

      // Persist the PARSED params, not the wire object: zod strips keys the
      // action does not declare, so a Slack secret typed before switching the
      // channel to email cannot ride along into the row in plaintext.
      return parsed.data as Record<string, unknown>;
    } catch (err) {
      this.raiseAsHandled(err);
    }
  }

  /**
   * ADR-043 Subject facet: blank collapses to null (legacy `filters` path);
   * non-empty is dry-run through the compiler so a malformed query is
   * refused with author feedback, not silently failed closed at dispatch.
   */
  private normalizeFilterQuery(input: AutomationApiUpsertInput): string | null {
    const filterQuery =
      input.filterQuery && input.filterQuery.trim() !== "" ? input.filterQuery.trim() : null;

    if (filterQuery === null) return null;

    try {
      this.collaborators.traceFilters.assertCompiles({
        query: filterQuery,
        projectId: input.projectId,
      });
    } catch (err) {
      throw new AutomationTraceFilterInvalidError(
        err instanceof Error ? err.message : "could not parse the query",
      );
    }

    return filterQuery;
  }

  /** Main's `connectSlackParams`: a Slack save points at a connection before persist. */
  async connectSlackParams({
    action,
    projectId,
    actorId,
    actionParams,
    stored,
  }: {
    action: AutomationAction;
    projectId: string;
    actorId: string;
    actionParams: Record<string, unknown>;
    stored?: unknown;
  }): Promise<Record<string, unknown>> {
    if (action !== TriggerAction.SEND_SLACK_MESSAGE) return actionParams;
    return this.collaborators.slackConnections.connectActionParams({
      projectId,
      actorId,
      actionParams:
        stored === undefined
          ? actionParams
          : this.collaborators.slackConnections.withKeptLegacySlackSecret({ actionParams, stored }),
    });
  }

  /**
   * Re-raises a thrown value on the typed channel, and never returns. Anything
   * unhandled degrades to "unknown" plus a trace id at the boundary (ADR-045).
   */
  raiseAsHandled(err: unknown): never {
    if (HandledError.isHandled(err)) throw err;

    if (isDispatchError(err)) {
      throw new NotificationDeliveryError(err.message, { customerMessage: err.customerMessage });
    }

    throw err;
  }
}

/** A graph alert notifies only, and names its threshold, severity and a graph of its project. */
async function assertGraphAlertDraft({
  input,
  rules,
}: {
  input: AutomationApiUpsertInput;
  rules: AutomationRulesService;
}): Promise<void> {
  if (!NOTIFY_TRIGGER_ACTIONS.has(input.action)) throw new GraphAlertChannelUnsupportedError();
  if (!input.graphAlert) throw new GraphAlertThresholdRequiredError();
  if (!input.alertType) throw new GraphAlertSeverityRequiredError();

  await rules.assertCustomGraphInProject({
    customGraphId: input.customGraphId ?? "",
    projectId: input.projectId,
  });
}
