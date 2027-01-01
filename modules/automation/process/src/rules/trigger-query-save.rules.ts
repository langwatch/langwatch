/**
 * What every save of a query-born trigger holds to, whichever surface writes it: the public API
 * and the authoring drawer. Specs: trigger-query.feature, follow-up-actions.feature.
 */
import {
  AutomationDatasetRowSourceMissingError,
  AutomationLabelQueryRequiredError,
  hasActionableTriggerFilters,
  isQueryRefusedPauseReason,
  TriggerFiltersRequiredError,
  TriggerMonitorMismatchError,
  TriggerValueAlertRuleError,
  type AutomationApiUpsertInput,
  type Trigger,
  type TriggerAction,
  type UpdateTriggerCommand,
} from "@langwatch/automation-contract";

/** Whether it says which traces by a filter query or by structured filters. */
export function statesTraceFilter(
  condition: Pick<AutomationApiUpsertInput, "filterQuery" | "filters">,
): boolean {
  return (
    (condition.filterQuery ?? "").trim() !== "" || hasActionableTriggerFilters(condition.filters)
  );
}

/**
 * What a saved trigger is left holding decides where a persist action's input comes from: a dataset
 * row from a mapping or a rows query, a label from a query whose plan names what a pass removes.
 * Judged on the row after the save, so an update that drops either is refused like a create.
 */
export function assertPersistActionHasSource(input: {
  action: TriggerAction;
  actionParams: Readonly<Record<string, unknown>>;
  query: string | null | undefined;
}): void {
  const hasQuery = (input.query ?? "").trim() !== "";
  if (input.action === "ADD_LABEL" && !hasQuery) throw new AutomationLabelQueryRequiredError();
  const mapped =
    input.actionParams.datasetMapping !== undefined && input.actionParams.datasetMapping !== null;
  if (input.action === "ADD_TO_DATASET" && !mapped && !hasQuery) {
    throw new AutomationDatasetRowSourceMissingError();
  }
}

/** A monitor or a value rule only travels beside a query, as on the public API. */
export function assertNoFollowUpWithoutQuery(input: AutomationApiUpsertInput): void {
  if (input.monitorId !== undefined && input.monitorId !== null) {
    throw new TriggerMonitorMismatchError();
  }
  if (input.valueAlert !== undefined) {
    throw new TriggerValueAlertRuleError({ reason: "not_a_value_query" });
  }
}

/** A value alert's query is its only condition unless it has a graph: never cleared or replaced. */
export function assertValueAlertKeepsACondition(
  stored: Pick<Trigger, "matchPlan" | "query" | "customGraphId">,
): void {
  const isValueAlert = stored.matchPlan?.shape === "value" && (stored.query ?? null) !== null;
  if (isValueAlert && stored.customGraphId === null) throw new TriggerFiltersRequiredError();
}

/** Whether a write starts the count of refused ticks over: another query, or a switch on or off. */
export function startsRefusalsOver(command: UpdateTriggerCommand): boolean {
  return command.query !== undefined || command.active !== undefined;
}

/**
 * The pause record a changed query leaves behind: the old one's refusal says nothing about it. The
 * trigger stays off until someone switches it on.
 */
export function refusalClearedByNewQuery({
  before,
  command,
}: {
  before: Pick<Trigger, "query" | "pausedReason"> | null;
  command: UpdateTriggerCommand;
}): Pick<UpdateTriggerCommand, "pausedReason" | "pausedAt"> {
  const isRewritten = command.query !== undefined && command.query !== (before?.query ?? null);
  const isRefused = isQueryRefusedPauseReason(before?.pausedReason);
  if (!isRewritten || !isRefused || command.pausedReason !== undefined) return {};
  return { pausedReason: null, pausedAt: null };
}
