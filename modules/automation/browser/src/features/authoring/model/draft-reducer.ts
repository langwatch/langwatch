import {
  type AlertType,
  DEFAULT_TRACE_DEBOUNCE_MS,
  findGraphAlertFromTriggerRow as parseGraphAlertRow,
  type AutomationFilterValue,
  type AutomationFilters,
  type GraphAlertOperator,
  type GraphAlertTimePeriod,
  reportSourceSchema,
  TriggerAction,
  type NotificationCadence,
} from "@langwatch/automation-contract";

import {
  type AllSlices,
  type ClientProviderRegistry,
  initialSlices,
  type ProviderClients,
  type SliceFor,
} from "../../../model/provider-registry.ts";
import { queryIsValid } from "./condition-query.ts";
import { describeCron, isValidCron } from "./report-schedule.ts";

export type { AutomationFilterValue, AutomationFilters };

/**
 * State machine for automation drawer: provider-agnostic logic extracted for unit testing.
 */

export type ConditionSource = "trace" | "customGraph" | "report";

/**
 * The content + schedule a scheduled REPORT captures (ADR-044). Mirrors the `reportActionParams`
 * the router persists: a source discriminated by kind plus a cron+timezone schedule. Flat here for
 * simple form binding.
 */
export type ReportSourceKind = "traceQuery" | "customGraph" | "dashboard";

export interface ReportDraft {
  sourceKind: ReportSourceKind;
  customGraphId: string | null;
  dashboardId: string | null;
  topN: number;
  cron: string;
  timezone: string;
}

export const INITIAL_REPORT_DRAFT: ReportDraft = {
  sourceKind: "traceQuery",
  customGraphId: null,
  dashboardId: null,
  topN: 5,
  cron: "0 9 * * 1",
  timezone: "UTC",
};

/**
 * The threshold rule a custom-graph alert fires on, mirroring the drawer's form and the Trigger
 * row's `actionParams`. At the draft root because Email and Slack share it.
 */
export interface GraphAlertDraft {
  seriesName: string;
  operator: GraphAlertOperator;
  threshold: number;
  timePeriod: GraphAlertTimePeriod;
}

export const INITIAL_GRAPH_ALERT_DRAFT: GraphAlertDraft = {
  seriesName: "",
  operator: "gt",
  threshold: 0,
  timePeriod: 60,
};

export interface AutomationDraft<C extends ProviderClients> {
  /** The chosen action, or null while the user is still picking. */
  action: TriggerAction | null;
  /** Shared identity. */
  name: string;
  alertType: AlertType | null;
  /** Where conditions come from — trace filters or a custom graph alert. */
  source: ConditionSource;
  filters: AutomationFilters;
  /**
   * ADR-043 Subject facet: the Traces-V2 liqe query of a trace-subject automation. Non-empty
   * supersedes `filters` (persisted as `{}`); empty keeps the legacy structured path. Only for
   * `source === "trace"`.
   */
  filterQuery: string | null;
  /**
   * The LangWatchQL query a saved trace automation watches in place of a filter. This editor has no
   * field for it: a save without a filter keeps it, a save with one replaces it.
   */
  storedQuery: string | null;
  customGraphId: string | null;
  /**
   * Threshold rule for graph alerts. Only meaningful when `source === "customGraph"`; carried
   * around the draft so type-switching back and forth doesn't wipe the user's threshold while
   * they're experimenting.
   */
  graphAlert: GraphAlertDraft;
  /**
   * Report content + schedule. Only meaningful when `source === "report"`; carried around so
   * type-switching doesn't wipe it.
   */
  report: ReportDraft;
  /**
   * Per-trigger digest cadence (ADR-026). Ignored at storage and dispatch time for persist actions,
   * so the draft value can sit dormant while the user is type-switching.
   */
  notificationCadence: NotificationCadence;
  /**
   * Per-trigger trace-readiness debounce in ms (ADR-026). The settle stage holds the trace this
   * long before re-evaluating filters; only meaningful for notify actions (persist actions ignore
   * it).
   */
  traceDebounceMs: number;
  /**
   * True once the user has looked at the cadence stage (opened it and hit Done, or changed either
   * knob). New drafts start unconfirmed so the defaults can't silently ship without the author ever
   * seeing them; hydrated rows start confirmed because the saved values were chosen.
   */
  cadenceConfirmed: boolean;
  /**
   * Per-provider slice — all present, so type-switching never loses the slice the user was on.
   */
  slices: AllSlices<C>;
}

export type DraftAction<C extends ProviderClients> =
  | { type: "SET_ACTION"; value: TriggerAction }
  | { type: "SET_NAME"; value: string }
  | { type: "SET_ALERT_TYPE"; value: AlertType | null }
  | { type: "SET_SOURCE"; value: ConditionSource }
  | { type: "SET_CUSTOM_GRAPH_ID"; value: string | null }
  | { type: "SET_FILTERS"; value: AutomationFilters }
  | { type: "SET_FILTER_QUERY"; value: string }
  | { type: "SET_GRAPH_ALERT"; value: GraphAlertDraft }
  | { type: "SET_REPORT"; value: ReportDraft }
  | { type: "SET_CADENCE"; value: NotificationCadence }
  | { type: "SET_TRACE_DEBOUNCE_MS"; value: number }
  | { type: "CONFIRM_CADENCE" }
  | SetSliceAction<C>
  | { type: "HYDRATE"; value: AutomationDraft<C> };

/**
 * Distributive shape: each TriggerAction maps to its own slice variant, so
 * `SEND_EMAIL` can't carry a Slack slice. Without the distributive `A
 * extends TriggerAction` form, the discriminator would do nothing.
 */
export type SetSliceAction<C extends ProviderClients> = {
  [A in TriggerAction]: {
    type: "SET_SLICE";
    action: A;
    slice: SliceFor<C, A>;
  };
}[TriggerAction];

function createInitialDraft<C extends ProviderClients>(
  registry: ClientProviderRegistry<C>,
): AutomationDraft<C> {
  return {
    action: null,
    name: "",
    alertType: null,
    source: "trace",
    filters: {},
    filterQuery: null,
    storedQuery: null,
    customGraphId: null,
    graphAlert: INITIAL_GRAPH_ALERT_DRAFT,
    report: INITIAL_REPORT_DRAFT,
    // Matches the app-layer create-default for notify triggers (ADR-026).
    // Persist actions ignore this at the router boundary, so leaving it set
    // here while the user is picking an action is safe.
    notificationCadence: "5min_digest",
    // Matches the `Trigger.traceDebounceMs` column default (ADR-026). Persist
    // actions ignore this at dispatch time, so a non-zero default is harmless
    // even while the user is type-switching.
    traceDebounceMs: DEFAULT_TRACE_DEBOUNCE_MS,
    cadenceConfirmed: false,
    slices: initialSlices(registry),
  };
}

/** The deliveries a graph alert can dispatch; the rest are trace-only. */
const GRAPH_ALERT_ACTIONS: ReadonlySet<TriggerAction | null> = new Set<TriggerAction | null>([
  TriggerAction.SEND_EMAIL,
  TriggerAction.SEND_SLACK_MESSAGE,
  TriggerAction.SEND_WEBHOOK,
]);

function reduceDraft<C extends ProviderClients>(
  state: AutomationDraft<C>,
  action: DraftAction<C>,
): AutomationDraft<C> {
  switch (action.type) {
    case "HYDRATE":
      return action.value;
    case "SET_ACTION":
      // Slices stay — switching type doesn't wipe the other provider's slice.
      return { ...state, action: action.value };
    case "SET_NAME":
      return { ...state, name: action.value };
    case "SET_ALERT_TYPE":
      return { ...state, alertType: action.value };
    case "SET_SOURCE":
      // Switching source clears the conditions tied to the other source so
      // we never persist stale filters next to a customGraphId or vice versa.
      // Graph alerts only support notify actions (email, Slack, webhook): a
      // previously picked persist action would be rejected at save time, so
      // switching to customGraph resets it and the user re-picks.
      if (action.value === "customGraph") {
        return {
          ...state,
          source: "customGraph",
          filters: {},
          filterQuery: null,
          action: GRAPH_ALERT_ACTIONS.has(state.action) ? state.action : null,
        };
      }
      if (action.value === "report") {
        // Reports notify only, on a schedule. `filterQuery` SURVIVES the
        // switch -- a trace-query report is scoped by it, so clearing it here
        // would drop the author's scope and notify on the newest traces.
        // `alertType` is cleared -- severity belongs to alerts only, and a
        // report has no facet to change a leaked "(WARNING)".
        return {
          ...state,
          source: "report",
          filters: {},
          customGraphId: null,
          alertType: null,
          action:
            state.action === "SEND_EMAIL" || state.action === "SEND_SLACK_MESSAGE"
              ? state.action
              : null,
        };
      }
      // Same for a trace automation: severity is an alert-only facet, so a
      // value left over from a prior "Alert" pick must not survive the switch.
      return {
        ...state,
        source: "trace",
        customGraphId: null,
        alertType: null,
      };
    case "SET_CUSTOM_GRAPH_ID":
      return { ...state, customGraphId: action.value };
    case "SET_FILTERS":
      return { ...state, filters: action.value };
    case "SET_FILTER_QUERY":
      return { ...state, filterQuery: action.value };
    case "SET_GRAPH_ALERT":
      return { ...state, graphAlert: action.value };
    case "SET_REPORT":
      return { ...state, report: action.value };
    case "SET_CADENCE":
      return {
        ...state,
        notificationCadence: action.value,
        cadenceConfirmed: true,
      };
    case "SET_TRACE_DEBOUNCE_MS":
      return {
        ...state,
        traceDebounceMs: action.value,
        cadenceConfirmed: true,
      };
    case "CONFIRM_CADENCE":
      return state.cadenceConfirmed ? state : { ...state, cadenceConfirmed: true };
    case "SET_SLICE":
      return {
        ...state,
        slices: { ...state.slices, [action.action]: action.slice },
      };
  }
}

/** The Automation / Report noun set for one preset. */
export interface PresetLabels {
  /** Drawer heading. */
  title: string;
  /** Footer save button. */
  saveButton: string;
  /** Toast title after a successful create. */
  createdToast: string;
  /** Toast title after a successful update. */
  updatedToast: string;
  /** Lowercase singular noun for inline copy ("this report has changes…"). */
  noun: string;
}

/**
 * The customer-facing nouns, keyed on the preset (`draft.source`). Two nouns,
 * not three (ADR-093 §1): watching a graph is still an automation, and the
 * third concept is a report, not a schedule. Storage and wire are untouched.
 */
export function presetLabels({
  source,
  isEdit,
}: {
  source: ConditionSource;
  isEdit: boolean;
}): PresetLabels {
  switch (source) {
    case "report":
      return {
        title: isEdit ? "Edit report" : "New report",
        saveButton: isEdit ? "Save report" : "Create report",
        createdToast: "Report created",
        updatedToast: "Report updated",
        noun: "report",
      };
    case "customGraph":
    case "trace":
      return {
        title: isEdit ? "Edit automation" : "Add automation",
        saveButton: isEdit ? "Save changes" : "Create automation",
        createdToast: "Automation created",
        updatedToast: "Automation updated",
        noun: "automation",
      };
  }
}

// ---- Helpers, all delegating via the provider registry ------------------

function notifyChannel<C extends ProviderClients>(
  registry: ClientProviderRegistry<C>,
  draft: AutomationDraft<C>,
): "email" | "slack" | "webhook" | null {
  switch (draft.action) {
    case TriggerAction.SEND_EMAIL:
      return registry.SEND_EMAIL.client.channel;
    case TriggerAction.SEND_SLACK_MESSAGE:
      return registry.SEND_SLACK_MESSAGE.client.channel;
    case TriggerAction.SEND_WEBHOOK:
      return registry.SEND_WEBHOOK.client.channel;
    default:
      return null;
  }
}

const EMPTY_TEMPLATES = {
  emailSubjectTemplate: null,
  emailBodyTemplate: null,
  slackTemplate: null,
  slackTemplateType: null,
} as const;

function templatesFromDraft<C extends ProviderClients>(
  registry: ClientProviderRegistry<C>,
  draft: AutomationDraft<C>,
) {
  switch (draft.action) {
    case TriggerAction.SEND_EMAIL:
      return registry.SEND_EMAIL.client.templatesFromSlice(draft.slices.SEND_EMAIL);
    case TriggerAction.SEND_SLACK_MESSAGE:
      return registry.SEND_SLACK_MESSAGE.client.templatesFromSlice(draft.slices.SEND_SLACK_MESSAGE);
    case TriggerAction.SEND_WEBHOOK:
      return registry.SEND_WEBHOOK.client.templatesFromSlice(draft.slices.SEND_WEBHOOK);
    default:
      return EMPTY_TEMPLATES;
  }
}

/**
 * Builds testFireTemplate input: customGraph needs graphAlert, report needs report (exactly one).
 */
export interface BuildTestFirePayloadInput<C extends ProviderClients> {
  draft: AutomationDraft<C>;
  projectId: string;
  channel: "email" | "slack" | "webhook";
  webhook: string | null;
  /** Slack bot connection: test-fires via the Web API to this channel. */
  botDestination?: { channelId: string; botToken: string | null } | null;
  /** The Slack connection a Slack test fire delivers through (ADR-093 §5a). */
  slackIntegrationId?: string | null;
  /** ADR-040 generic HTTP destination: the full request the test fire sends. */
  webhookDestination?: {
    url: string;
    method: "POST" | "PUT" | "PATCH";
    headers: Record<string, string>;
    bodyTemplate: string | null;
  } | null;
  /** The saved automation being edited, so a kept bot token can be resolved. */
  automationId?: string;
  graphName?: string | null;
  seriesLabel?: string | null;
}

function buildTestFirePayload<C extends ProviderClients>(
  registry: ClientProviderRegistry<C>,
  input: BuildTestFirePayloadInput<C>,
) {
  const {
    draft,
    projectId,
    channel,
    webhook,
    botDestination,
    slackIntegrationId,
    webhookDestination,
    automationId,
    graphName,
    seriesLabel,
  } = input;
  const isGraphAlert = draft.source === "customGraph";
  const isReport = draft.source === "report";
  return {
    projectId,
    channel,
    trigger: {
      name: draft.name || "Your automation",
      alertType: draft.alertType,
    },
    draft: templatesFromDraft(registry, draft),
    webhook,
    botDestination: botDestination ?? null,
    ...(slackIntegrationId ? { slackIntegrationId } : {}),
    webhookDestination: webhookDestination ?? null,
    ...(automationId ? { automationId } : {}),
    graphAlert: isGraphAlert
      ? {
          graphName: graphName ?? undefined,
          metricLabel: seriesLabel ?? undefined,
          operator: draft.graphAlert.operator,
          threshold: draft.graphAlert.threshold,
          timePeriodMinutes: draft.graphAlert.timePeriod,
        }
      : null,
    report: isReport
      ? {
          sourceKind: draft.report.sourceKind,
          // Sentence-form, already timezone-qualified — the report templates
          // print the schedule, they don't re-derive it from a cron.
          scheduleLabel: describeCron(draft.report.cron, draft.report.timezone),
        }
      : null,
  };
}

function actionParamsFromDraft<C extends ProviderClients>(
  registry: ClientProviderRegistry<C>,
  draft: AutomationDraft<C>,
) {
  switch (draft.action) {
    case TriggerAction.SEND_EMAIL:
      return registry.SEND_EMAIL.client.toActionParams(draft.slices.SEND_EMAIL);
    case TriggerAction.SEND_SLACK_MESSAGE:
      return registry.SEND_SLACK_MESSAGE.client.toActionParams(draft.slices.SEND_SLACK_MESSAGE);
    case TriggerAction.SEND_WEBHOOK:
      return registry.SEND_WEBHOOK.client.toActionParams(draft.slices.SEND_WEBHOOK);
    case TriggerAction.ADD_TO_DATASET:
      return registry.ADD_TO_DATASET.client.toActionParams(draft.slices.ADD_TO_DATASET);
    case TriggerAction.ADD_TO_ANNOTATION_QUEUE:
      return registry.ADD_TO_ANNOTATION_QUEUE.client.toActionParams(
        draft.slices.ADD_TO_ANNOTATION_QUEUE,
      );
    case TriggerAction.ADD_LABEL:
      return registry.ADD_LABEL.client.toActionParams(draft.slices.ADD_LABEL);
    default:
      return {};
  }
}

export function filtersAreSet(filters: AutomationFilters): boolean {
  return Object.values(filters).some(
    (v) => v && (Array.isArray(v) ? v.length > 0 : Object.keys(v).length > 0),
  );
}

/**
 * The "what" facet (ADR-043 Subject): is the thing it's about chosen?
 * Automation needs a trace filter (or legacy structured filter); Alert
 * needs a graph and series; Report needs a trace table, graph, or dashboard.
 */
export function subjectIsSet<C extends ProviderClients>(draft: AutomationDraft<C>): boolean {
  if (draft.source === "customGraph") {
    return draft.customGraphId !== null && draft.graphAlert.seriesName.length > 0;
  }
  if (draft.source === "report") {
    const r = draft.report;
    return (
      r.sourceKind === "traceQuery" ||
      (r.sourceKind === "customGraph" && r.customGraphId !== null) ||
      (r.sourceKind === "dashboard" && r.dashboardId !== null)
    );
  }
  return traceFilterIsSet(draft) || draft.storedQuery !== null;
}

/** Whether the author's own conditions say which traces, as a query or as structured filters. */
function traceFilterIsSet<C extends ProviderClients>(draft: AutomationDraft<C>): boolean {
  return filterQueryIsSet(draft.filterQuery) || filtersAreSet(draft.filters);
}

/** The query a save of this draft keeps, or null once conditions stand in its place. */
export function keptQueryOf<C extends ProviderClients>(draft: AutomationDraft<C>): string | null {
  return draft.source === "trace" && !traceFilterIsSet(draft) ? draft.storedQuery : null;
}

/**
 * `subjectIsSet`, and for a trace query also that it parses and names nothing
 * suspicious: the green check means "this will match", not "this is filled".
 */
export function subjectIsValid<C extends ProviderClients>(draft: AutomationDraft<C>): boolean {
  if (!subjectIsSet(draft)) return false;
  if (draft.source !== "trace" || !filterQueryIsSet(draft.filterQuery)) return true;
  return queryIsValid(draft.filterQuery);
}

/** A trace-subject query is set when it has non-whitespace content. */
export function filterQueryIsSet(filterQuery: string | null): boolean {
  return (filterQuery ?? "").trim().length > 0;
}

/**
 * Tests run-trigger timing: automation always, alert needs threshold, report needs valid cron.
 */
export function cadenceIsSet<C extends ProviderClients>(draft: AutomationDraft<C>): boolean {
  if (draft.source === "customGraph") {
    return Number.isFinite(draft.graphAlert.threshold);
  }
  if (draft.source === "report") {
    return isValidCron({
      cron: draft.report.cron,
      timezone: draft.report.timezone,
    });
  }
  return true;
}

export function conditionsAreSet<C extends ProviderClients>(draft: AutomationDraft<C>): boolean {
  if (!subjectIsSet(draft) || !cadenceIsSet(draft)) return false;
  // Alerts additionally require a severity (ADR-043 facet 5) — without the
  // series the dispatcher has no metric, and the router rejects a graph
  // alert with no severity, so gating it here keeps Save honest instead of
  // surfacing a server 400.
  if (draft.source === "customGraph") return draft.alertType !== null;
  return true;
}

/**
 * Channel-setup completeness ONLY -- excludes the name. A complete
 * Slack/email section goes green even with an empty name; the name gates
 * Save on its own field, not this indicator.
 */
export function configIsComplete<C extends ProviderClients>(
  registry: ClientProviderRegistry<C>,
  draft: AutomationDraft<C>,
): boolean {
  switch (draft.action) {
    case TriggerAction.SEND_EMAIL:
      return registry.SEND_EMAIL.client.isComplete(draft.slices.SEND_EMAIL);
    case TriggerAction.SEND_SLACK_MESSAGE:
      return registry.SEND_SLACK_MESSAGE.client.isComplete(draft.slices.SEND_SLACK_MESSAGE);
    case TriggerAction.SEND_WEBHOOK:
      return registry.SEND_WEBHOOK.client.isComplete(draft.slices.SEND_WEBHOOK);
    case TriggerAction.ADD_TO_DATASET:
      return registry.ADD_TO_DATASET.client.isComplete(draft.slices.ADD_TO_DATASET);
    case TriggerAction.ADD_TO_ANNOTATION_QUEUE:
      return registry.ADD_TO_ANNOTATION_QUEUE.client.isComplete(
        draft.slices.ADD_TO_ANNOTATION_QUEUE,
      );
    case TriggerAction.ADD_LABEL:
      return registry.ADD_LABEL.client.isComplete(draft.slices.ADD_LABEL);
    default:
      return false;
  }
}

/**
 * Operator labels matching the dashboard "Configure Alert" copy verbatim so the experience is
 * identical between the two creation paths.
 */
export const OPERATOR_LABELS: Record<GraphAlertOperator, string> = {
  gt: "greater than",
  lt: "less than",
  gte: "greater than or equal",
  lte: "less than or equal",
  eq: "equal to",
};

/** Time-period labels mirroring the dashboard "Time Period" select. */
export const TIME_PERIOD_LABELS: Record<GraphAlertTimePeriod, string> = {
  1: "1 minute",
  5: "5 minutes",
  15: "15 minutes",
  30: "30 minutes",
  60: "1 hour",
  1440: "1 day",
};

export function configurationSummary<C extends ProviderClients>(
  registry: ClientProviderRegistry<C>,
  draft: AutomationDraft<C>,
): string {
  if (!draft.action) return "Choose where it delivers";
  const identity = { name: draft.name };
  switch (draft.action) {
    case TriggerAction.SEND_EMAIL:
      return registry.SEND_EMAIL.client.summary(draft.slices.SEND_EMAIL, identity);
    case TriggerAction.SEND_SLACK_MESSAGE:
      return registry.SEND_SLACK_MESSAGE.client.summary(draft.slices.SEND_SLACK_MESSAGE, identity);
    case TriggerAction.SEND_WEBHOOK:
      return registry.SEND_WEBHOOK.client.summary(draft.slices.SEND_WEBHOOK, identity);
    case TriggerAction.ADD_TO_DATASET:
      return registry.ADD_TO_DATASET.client.summary(draft.slices.ADD_TO_DATASET, identity);
    case TriggerAction.ADD_TO_ANNOTATION_QUEUE:
      return registry.ADD_TO_ANNOTATION_QUEUE.client.summary(
        draft.slices.ADD_TO_ANNOTATION_QUEUE,
        identity,
      );
    case TriggerAction.ADD_LABEL:
      return registry.ADD_LABEL.client.summary(draft.slices.ADD_LABEL, identity);
  }
}

/**
 * True when the active action is a notify provider — used to gate the preview pane, cadence stage,
 * and test-fire UI.
 */
export function isNotifyAction<C extends ProviderClients>(draft: AutomationDraft<C>): boolean {
  return (
    draft.action === TriggerAction.SEND_EMAIL ||
    draft.action === TriggerAction.SEND_SLACK_MESSAGE ||
    draft.action === TriggerAction.SEND_WEBHOOK
  );
}

/**
 * The graph-alert threshold rule from a Trigger row's `actionParams`, or the seeded defaults for
 * non-alert or unexpected rows; edit hydration relies on it.
 */
export function extractGraphAlertFromTriggerRow(actionParams: unknown): GraphAlertDraft {
  // Delegates to the server-side SSOT parser (`parseGraphAlertRow`, same
  // Zod schema as the writer) so edit-hydration can't drift from the row
  // shape, falling back to seeded defaults on any parse failure since the
  // drawer's contract needs a filled draft, never a null.
  const parsed = parseGraphAlertRow(actionParams);
  if (!parsed) return INITIAL_GRAPH_ALERT_DRAFT;
  return {
    operator: parsed.operator,
    timePeriod: parsed.timePeriod,
    threshold: parsed.threshold,
    seriesName: parsed.seriesName,
  };
}

/**
 * Extracts report from Trigger row's actionParams, preserving invalid crons for user correction.
 */
export function extractReportFromTriggerRow(actionParams: unknown): ReportDraft {
  if (typeof actionParams !== "object" || actionParams === null) {
    return INITIAL_REPORT_DRAFT;
  }
  const { source, schedule } = actionParams as {
    source?: unknown;
    schedule?: { cron?: unknown; timezone?: unknown };
  };
  const draft: ReportDraft = {
    ...INITIAL_REPORT_DRAFT,
    cron: typeof schedule?.cron === "string" ? schedule.cron : INITIAL_REPORT_DRAFT.cron,
    timezone:
      typeof schedule?.timezone === "string" && schedule.timezone.trim() !== ""
        ? schedule.timezone
        : INITIAL_REPORT_DRAFT.timezone,
  };
  const parsed = reportSourceSchema.safeParse(source);
  if (!parsed.success) return draft;
  const content = parsed.data;
  return {
    ...draft,
    sourceKind: content.kind,
    customGraphId: content.kind === "customGraph" ? content.customGraphId : null,
    dashboardId: content.kind === "dashboard" ? content.dashboardId : null,
    topN: content.kind === "traceQuery" ? content.topN : INITIAL_REPORT_DRAFT.topN,
  };
}

/**
 * Map the flat `ReportDraft` to the `report` upsert input (source discriminated
 * union + schedule) the automations router validates.
 */
export function reportInputFromDraft(report: ReportDraft): {
  source:
    | { kind: "traceQuery"; filters: Record<string, unknown>; topN: number }
    | { kind: "customGraph"; customGraphId: string }
    | { kind: "dashboard"; dashboardId: string };
  schedule: { cron: string; timezone: string };
  compareToPrevious: boolean;
} {
  const schedule = { cron: report.cron, timezone: report.timezone };
  if (report.sourceKind === "customGraph") {
    return {
      source: {
        kind: "customGraph",
        customGraphId: report.customGraphId ?? "",
      },
      schedule,
      compareToPrevious: false,
    };
  }
  if (report.sourceKind === "dashboard") {
    return {
      source: { kind: "dashboard", dashboardId: report.dashboardId ?? "" },
      schedule,
      compareToPrevious: false,
    };
  }
  return {
    source: { kind: "traceQuery", filters: {}, topN: report.topN },
    schedule,
    compareToPrevious: false,
  };
}

export function createAutomationDraftModel<C extends ProviderClients>(
  registry: ClientProviderRegistry<C>,
) {
  return {
    INITIAL_DRAFT: createInitialDraft(registry),
    reducer: (state: AutomationDraft<C>, action: DraftAction<C>) => reduceDraft(state, action),
    notifyChannel: (draft: AutomationDraft<C>) => notifyChannel(registry, draft),
    templatesFromDraft: (draft: AutomationDraft<C>) => templatesFromDraft(registry, draft),
    buildTestFirePayload: (input: BuildTestFirePayloadInput<C>) =>
      buildTestFirePayload(registry, input),
    actionParamsFromDraft: (draft: AutomationDraft<C>) => actionParamsFromDraft(registry, draft),
    configIsComplete: (draft: AutomationDraft<C>) => configIsComplete(registry, draft),
    configurationSummary: (draft: AutomationDraft<C>) => configurationSummary(registry, draft),
    isNotifyAction,
    filtersAreSet,
    subjectIsSet,
    subjectIsValid,
    filterQueryIsSet,
    keptQueryOf,
    cadenceIsSet,
    conditionsAreSet,
    presetLabels,
    OPERATOR_LABELS,
    TIME_PERIOD_LABELS,
    extractGraphAlertFromTriggerRow,
    extractReportFromTriggerRow,
    reportInputFromDraft,
  };
}
