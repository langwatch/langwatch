/**
 * The follow-up actions block as state: the alert, dataset, label and annotation queue action it
 * draws, plus every other trigger of the evaluation kept as it is. Read from the stored triggers,
 * saved as one set. Spec: modules/monitor/specs/online-evaluation-editor-follow-up-actions.feature
 */
import {
  annotationQueueActionParamsSchema,
  datasetMappingSchema,
  labelActionParamsSchema,
  type FollowUpActionDraft,
  type TriggerMatchPlan,
} from "@langwatch/automation-contract";
import { z } from "zod";

import { hasMapping } from "../features/authoring/model/dataset-mapping.ts";
import type { DatasetMapping } from "../features/authoring/model/dataset-slice.ts";
import {
  actionParamsOf,
  defaultAlertDelivery,
  deriveDeliveryIssue,
  isNotifyAction,
  parseDeliveryDraft,
  type DeliveryDraft,
  type NamedRef,
  type SlackDestination,
} from "./delivery-draft.ts";
import {
  buildBatchRule,
  buildRateRule,
  buildScoreRule,
  DEFAULT_BATCH_WHEN,
  DEFAULT_FOLLOW_UP_CADENCE,
  parseFail,
  isDrawableWhen,
  parseFollowUpWhen,
  printDatasetStatement,
  printFailStatement,
  printFollowUpStatement,
  type FollowUpWhen,
} from "./follow-up-statement.ts";

/** A project's dataset with the columns a follow-up can fill. */
export type FollowUpDatasetRef = NamedRef & Readonly<{ columns: readonly string[] }>;

const keptMappingSchema = z.object({ datasetMapping: datasetMappingSchema });

/** The column mapping a dataset action was saved with; none for one that fills by name. */
export function keptMappingOf(kept: FollowUpDataset["kept"]): DatasetMapping | undefined {
  const parsed = keptMappingSchema.safeParse(kept);
  const mapping = parsed.success ? parsed.data.datasetMapping : undefined;
  return mapping && hasMapping(mapping) ? mapping : undefined;
}

type NotifyDraft = Exclude<DeliveryDraft, { action: "ADD_TO_DATASET" }>;

/** The stored trigger a drawn action rewrites; its name stays, a new action gets one generated. */
type StoredRef = Readonly<{ triggerId?: string | undefined; name?: string | undefined }>;

export type FollowUpAlert = StoredRef &
  Readonly<{
    on: boolean;
    delivery: NotifyDraft;
    when: FollowUpWhen;
    /** What the stored trigger watches; switched to the other, the alert is saved as a new one. */
    storedKind?: FollowUpWhen["kind"] | undefined;
  }>;

export type FollowUpDataset = StoredRef &
  Readonly<{
    on: boolean;
    datasetId: string;
    /** Stored settings besides the dataset (its column mapping), saved as read while it stays. */
    kept?: Readonly<Record<string, unknown>> | undefined;
  }>;

/** Labels the traces of failing results; a later pass takes the label off when removeOnPass. */
export type FollowUpLabel = StoredRef &
  Readonly<{
    on: boolean;
    label: string;
    removeOnPass: boolean;
  }>;

/** Sends the traces of failing results to people or annotation queues for review. */
export type FollowUpAnnotation = StoredRef &
  Readonly<{
    on: boolean;
    annotators: readonly NamedRef[];
  }>;

/** A stored trigger the block does not draw: kept, shown as a summary with a link. */
export type FollowUpUndrawn = Readonly<{
  id: string;
  name: string;
  action: string;
  query?: string | null | undefined;
  matchPlan?: TriggerMatchPlan | null | undefined;
  monitorId?: string | null | undefined;
  customGraphId: string | null;
  actionParams: Readonly<Record<string, unknown>>;
  notificationCadence: string;
}>;

export type FollowUpBlockState = Readonly<{
  alert: FollowUpAlert;
  dataset: FollowUpDataset;
  label: FollowUpLabel;
  annotation: FollowUpAnnotation;
  /** The score a fail is under, shared by every action on a fail; none reads the pass or fail. */
  failLine?: Readonly<{ line: number; isStarting?: boolean }> | undefined;
  undrawn: readonly FollowUpUndrawn[];
}>;

/** The fields of a stored follow-up action the block reads. */
export type StoredFollowUp = FollowUpUndrawn &
  Readonly<{
    active: boolean;
    pausedWithEvaluation?: boolean | undefined;
    templates?: Readonly<Record<string, string | null>> | undefined;
  }>;

/** Custom message templates the block has no control for: such an alert stays undrawn. */
function hasCustomTemplates(trigger: StoredFollowUp): boolean {
  return Object.values(trigger.templates ?? {}).some((value) => value !== null && value !== "");
}

/** What an alert reads before the member changes anything: every fail, to them, grouped. */
export function defaultFollowUpAlert(email: string | null | undefined): FollowUpAlert {
  return {
    on: false,
    delivery: defaultAlertDelivery(email) as NotifyDraft,
    when: { kind: "every_fail", cadence: DEFAULT_FOLLOW_UP_CADENCE },
  };
}

const EMPTY_DATASET: FollowUpDataset = { on: false, datasetId: "" };
const EMPTY_LABEL: FollowUpLabel = { on: false, label: "", removeOnPass: true };
const EMPTY_ANNOTATION: FollowUpAnnotation = { on: false, annotators: [] };

/** A drawn action, with the line its fail is under when it reads one off the score. */
type Parsed<Action> = Readonly<{ action: Action; fail?: { failLine?: number } | undefined }>;

function parseAlert({
  trigger,
  monitorId,
}: {
  trigger: StoredFollowUp;
  monitorId: string;
}): Parsed<FollowUpAlert> | undefined {
  if (!isNotifyAction(trigger.action) || hasCustomTemplates(trigger)) return undefined;
  const when = parseFollowUpWhen({ trigger, monitorId });
  const delivery = parseDeliveryDraft(trigger);
  if (!when || !isDrawableWhen(when) || !delivery || delivery.action === "ADD_TO_DATASET") {
    return undefined;
  }
  const alert = {
    triggerId: trigger.id,
    name: trigger.name,
    on: trigger.active,
    delivery,
    storedKind: when.kind,
  };
  if (when.kind !== "every_fail") return { action: { ...alert, when } };
  const { failLine, ...grouped } = when;
  return {
    action: { ...alert, when: grouped },
    fail: failLine === undefined ? {} : { failLine },
  };
}

function parseDataset({
  trigger,
  monitorId,
}: {
  trigger: StoredFollowUp;
  monitorId: string;
}): Parsed<FollowUpDataset> | undefined {
  if (trigger.action !== "ADD_TO_DATASET") return undefined;
  const fail = parseFail({ query: trigger.query, monitorId, print: printDatasetStatement });
  const delivery = parseDeliveryDraft(trigger);
  if (!fail || delivery?.action !== "ADD_TO_DATASET") return undefined;
  const action = {
    triggerId: trigger.id,
    name: trigger.name,
    on: trigger.active,
    datasetId: delivery.datasetId,
    kept: delivery.kept,
  };
  return { action, fail };
}

function parseLabel({
  trigger,
  monitorId,
}: {
  trigger: StoredFollowUp;
  monitorId: string;
}): Parsed<FollowUpLabel> | undefined {
  if (trigger.action !== "ADD_LABEL") return undefined;
  const fail = parseFail({ query: trigger.query, monitorId, print: printFailStatement });
  const params = labelActionParamsSchema.safeParse(trigger.actionParams);
  if (!fail || !params.success) return undefined;
  const action = {
    triggerId: trigger.id,
    name: trigger.name,
    on: trigger.active,
    label: params.data.label,
    removeOnPass: params.data.removeOnPass,
  };
  return { action, fail };
}

function parseAnnotation({
  trigger,
  monitorId,
}: {
  trigger: StoredFollowUp;
  monitorId: string;
}): Parsed<FollowUpAnnotation> | undefined {
  if (trigger.action !== "ADD_TO_ANNOTATION_QUEUE") return undefined;
  const fail = parseFail({ query: trigger.query, monitorId, print: printFailStatement });
  const params = annotationQueueActionParamsSchema.safeParse(trigger.actionParams);
  if (!fail || !params.success) return undefined;
  const action = {
    triggerId: trigger.id,
    name: trigger.name,
    on: trigger.active,
    annotators: params.data.annotators,
  };
  return { action, fail };
}

/**
 * The block's state from the evaluation's stored actions; the first of each kind is drawn. A
 * paused one stays undrawn: a tick means saved and live, so drawing it would delete or wake it.
 */
export function parseFollowUpBlock({
  triggers,
  monitorId,
  email,
}: {
  triggers: readonly StoredFollowUp[];
  monitorId: string | undefined;
  email: string | null | undefined;
}): FollowUpBlockState {
  const drawn: Drawn = {};
  const undrawn: FollowUpUndrawn[] = [];
  for (const trigger of triggers) {
    const isDrawn = trigger.active && !!monitorId && drawInto({ drawn, trigger, monitorId });
    if (!isDrawn) undrawn.push(trigger);
  }
  return {
    alert: drawn.alert ?? defaultFollowUpAlert(email),
    dataset: drawn.dataset ?? EMPTY_DATASET,
    label: drawn.label ?? EMPTY_LABEL,
    annotation: drawn.annotation ?? EMPTY_ANNOTATION,
    ...(drawn.fail?.failLine === undefined ? {} : { failLine: { line: drawn.fail.failLine } }),
    undrawn,
  };
}

type Drawn = {
  alert?: FollowUpAlert;
  dataset?: FollowUpDataset;
  label?: FollowUpLabel;
  annotation?: FollowUpAnnotation;
  /** What the actions drawn so far count as a fail; one that reads another fail stays undrawn. */
  fail?: { failLine?: number } | undefined;
};

/** Draws the trigger into the first free control it prints back into; false when none fits. */
function drawInto({
  drawn,
  trigger,
  monitorId,
}: {
  drawn: Drawn;
  trigger: StoredFollowUp;
  monitorId: string;
}): boolean {
  return (
    drawSlot({ drawn, slot: "alert", parsed: parseAlert({ trigger, monitorId }) }) ||
    drawSlot({ drawn, slot: "dataset", parsed: parseDataset({ trigger, monitorId }) }) ||
    drawSlot({ drawn, slot: "label", parsed: parseLabel({ trigger, monitorId }) }) ||
    drawSlot({ drawn, slot: "annotation", parsed: parseAnnotation({ trigger, monitorId }) })
  );
}

function drawSlot<Slot extends "alert" | "dataset" | "label" | "annotation">({
  drawn,
  slot,
  parsed,
}: {
  drawn: Drawn;
  slot: Slot;
  parsed: Parsed<NonNullable<Drawn[Slot]>> | undefined;
}): boolean {
  if (!parsed || drawn[slot]) return false;
  const { action, fail } = parsed;
  if (fail && drawn.fail && drawn.fail.failLine !== fail.failLine) return false;
  drawn[slot] = action;
  drawn.fail ??= fail;
  return true;
}

/**
 * The draft after a failed save, against the live set read again: a drawn action no longer live
 * takes a new live one in its slot or saves as new, and the live actions it does not draw stay.
 * An action the draft already kept undrawn is never taken into a slot, so it is never dropped.
 */
export function withLiveFollowUps({
  state,
  live,
  monitorId,
}: {
  state: FollowUpBlockState;
  live: readonly StoredFollowUp[];
  monitorId: string;
}): FollowUpBlockState {
  const liveIds = new Set(live.map((trigger) => trigger.id));
  const keptIds = new Set(state.undrawn.map((trigger) => trigger.id));
  const fresh = parseFollowUpBlock({
    triggers: live.filter((trigger) => !keptIds.has(trigger.id)),
    monitorId,
    email: undefined,
  });
  const isLive = (ref: StoredRef) => ref.triggerId !== undefined && liveIds.has(ref.triggerId);
  const alert = isLive(state.alert)
    ? state.alert
    : { ...state.alert, ...refOf(fresh.alert), storedKind: fresh.alert.storedKind };
  const dataset = isLive(state.dataset)
    ? state.dataset
    : { ...state.dataset, ...refOf(fresh.dataset) };
  const label = isLive(state.label) ? state.label : { ...state.label, ...refOf(fresh.label) };
  const annotation = isLive(state.annotation)
    ? state.annotation
    : { ...state.annotation, ...refOf(fresh.annotation) };
  const drawnIds = new Set([alert, dataset, label, annotation].map((action) => action.triggerId));
  const undrawn = live.filter((trigger) => !drawnIds.has(trigger.id));
  return { ...state, alert, dataset, label, annotation, undrawn };
}

function refOf(ref: StoredRef): { triggerId: string | undefined; name: string | undefined } {
  return { triggerId: ref.triggerId, name: ref.name };
}

/**
 * The ticked alert's save. A trigger keeps its kind for life, so a switch between every fail and
 * the pass rate writes a new one that names the stored one as replaced (its saved webhook secrets
 * carry over), and the stored one goes with the rest of the set it is not named in.
 */
function alertSaveOf({
  alert,
  failLine,
  monitorId,
  evaluationName,
}: {
  alert: FollowUpAlert;
  failLine: number | undefined;
  monitorId: string;
  evaluationName: string;
}): FollowUpActionDraft {
  const stored = alert.triggerId;
  const isSameKind = stored !== undefined && alert.storedKind === alert.when.kind;
  return {
    kind: "save",
    ...storedRefOf({ stored, isSameKind }),
    name: (isSameKind && alert.name) || alertName({ evaluationName, when: alert.when }),
    action: alert.delivery.action,
    query:
      alert.when.kind === "every_fail"
        ? printFailStatement({ monitorId, failLine })
        : printFollowUpStatement({ monitorId, when: alert.when }),
    actionParams: actionParamsOf(alert.delivery),
    ...followUpRuleOf(alert.when),
    active: true,
  };
}

/** What a save sends beside the statement: the value rule, or how every fail is grouped. */
function followUpRuleOf(when: FollowUpWhen) {
  if (when.kind === "rate") return { valueAlert: buildRateRule(when) };
  if (when.kind === "score") return { valueAlert: buildScoreRule(when) };
  if (when.kind === "batch") return { valueAlert: buildBatchRule(when) };
  return { notificationCadence: when.cadence };
}

/**
 * The alert as the evaluation's level allows it: at batch level it fires on settled windows, at
 * any other level never. A stored alert of the other level saves as a replacement (ADR-263).
 */
export function fitFollowUpLevel({
  state,
  isBatch,
}: {
  state: FollowUpBlockState;
  isBatch: boolean;
}): FollowUpBlockState {
  const isBatchWhen = state.alert.when.kind === "batch";
  if (isBatch === isBatchWhen) return state;
  const when: FollowUpWhen = isBatch
    ? DEFAULT_BATCH_WHEN
    : { kind: "every_fail", cadence: DEFAULT_FOLLOW_UP_CADENCE };
  return { ...state, alert: { ...state.alert, when } };
}

/** An average score line nobody typed, moved to where the judge's range now starts it. */
export function withStartingScoreLine({
  state,
  scoreLine,
}: {
  state: FollowUpBlockState;
  scoreLine: number;
}): FollowUpBlockState {
  const { when } = state.alert;
  if (when.kind !== "score" && when.kind !== "batch") return state;
  if (!when.isStartingLine || when.threshold === scoreLine) return state;
  return { ...state, alert: { ...state.alert, when: { ...when, threshold: scoreLine } } };
}

/**
 * The line a fail is under, as the evaluation answers: a score needs one, a pass or fail none.
 * Answers the editor cannot tell keep the line they have, see withoutScoreLine.
 */
export function fitFailLine({
  state,
  answers,
  scoreLine,
}: {
  state: FollowUpBlockState;
  answers: "score" | "verdict" | undefined;
  scoreLine: number;
}): FollowUpBlockState {
  const { failLine } = state;
  if (answers === undefined) return state;
  if (answers === "verdict") return failLine ? { ...state, failLine: undefined } : state;
  if (failLine && (!failLine.isStarting || failLine.line === scoreLine)) return state;
  return { ...state, failLine: { line: scoreLine, isStarting: true } };
}

/**
 * The state once a judge the editor cannot tell the answers of, such as PII detection, takes the
 * place of one it can: a line set for the other judge's score would fail clean traces, so only a
 * line stored for this evaluation while it had such a judge comes back.
 */
export function withoutScoreLine({
  state,
  stored,
}: {
  state: FollowUpBlockState;
  stored: FollowUpBlockState | undefined;
}): FollowUpBlockState {
  return { ...state, failLine: stored?.failLine };
}

/** An edit of the shown state: a part the row fitted by itself and the member left stays as set. */
export function withShownEdit({
  asSet,
  shown,
  next,
}: {
  asSet: FollowUpBlockState;
  shown: FollowUpBlockState;
  next: FollowUpBlockState;
}): FollowUpBlockState {
  return {
    ...next,
    alert: next.alert === shown.alert ? asSet.alert : next.alert,
    failLine: next.failLine === shown.failLine ? asSet.failLine : next.failLine,
  };
}

/** Whether a ticked action acts on a fail, so what counts as one shows. */
export function hasActionOnFail(state: FollowUpBlockState): boolean {
  const { alert, dataset, label, annotation } = state;
  return (alert.on && alert.when.kind === "every_fail") || dataset.on || label.on || annotation.on;
}

/** The stored alert a save rewrites, or the one it replaces after a switch of kind. */
function storedRefOf({ stored, isSameKind }: { stored: string | undefined; isSameKind: boolean }) {
  if (stored === undefined) return {};
  return isSameKind ? { triggerId: stored } : { replaces: stored };
}

/** The alert's name in the Automations list. */
function alertName({ evaluationName, when }: { evaluationName: string; when: FollowUpWhen }) {
  if (when.kind === "batch") return `${evaluationName}: batch alert`;
  if (when.kind === "score") return `${evaluationName}: average score alert`;
  return when.kind === "rate"
    ? `${evaluationName}: pass rate alert`
    : `${evaluationName}: alert on fail`;
}

/** The stored actions this draft was read from: a save removes only these when left out. */
export function seenFollowUpIds(state: FollowUpBlockState): string[] {
  const drawn = [state.alert, state.dataset, state.label, state.annotation].map(
    (action) => action.triggerId,
  );
  return [
    ...state.undrawn.map((trigger) => trigger.id),
    ...drawn.filter((id): id is string => id !== undefined),
  ];
}

/** The set saveFollowUpActions takes: undrawn ones kept, each drawn one saved while ticked. */
export function buildFollowUpActions({
  state,
  monitorId,
  evaluationName,
}: {
  state: FollowUpBlockState;
  monitorId: string;
  evaluationName: string;
}): FollowUpActionDraft[] {
  const name = evaluationName.trim() || "Online evaluation";
  const actions: FollowUpActionDraft[] = state.undrawn.map((trigger) => ({
    kind: "keep",
    triggerId: trigger.id,
  }));
  const { alert, dataset, label, annotation } = state;
  const failLine = state.failLine?.line;
  if (alert.on) actions.push(alertSaveOf({ alert, failLine, monitorId, evaluationName: name }));
  if (dataset.on) {
    actions.push({
      kind: "save",
      ...(dataset.triggerId ? { triggerId: dataset.triggerId } : {}),
      name: dataset.name ?? `${name}: failures to dataset`,
      action: "ADD_TO_DATASET",
      query: printDatasetStatement({ monitorId, failLine }),
      actionParams: { ...dataset.kept, datasetId: dataset.datasetId },
      active: true,
    });
  }
  if (label.on) {
    actions.push({
      kind: "save",
      ...(label.triggerId ? { triggerId: label.triggerId } : {}),
      name: label.name ?? `${name}: label failures`,
      action: "ADD_LABEL",
      query: printFailStatement({ monitorId, failLine }),
      actionParams: { label: label.label.trim(), removeOnPass: label.removeOnPass },
      active: true,
    });
  }
  if (annotation.on) {
    actions.push({
      kind: "save",
      ...(annotation.triggerId ? { triggerId: annotation.triggerId } : {}),
      name: annotation.name ?? `${name}: failures to review`,
      action: "ADD_TO_ANNOTATION_QUEUE",
      query: printFailStatement({ monitorId, failLine }),
      actionParams: {
        annotators: annotation.annotators.map(({ id, name: who }) => ({ id, name: who })),
      },
      active: true,
    });
  }
  return actions;
}

/** What each ticked action still misses before the evaluation can save. */
export type FollowUpIssues = Readonly<{
  alert?: string | undefined;
  dataset?: string | undefined;
  label?: string | undefined;
  annotation?: string | undefined;
}>;

function labelIssueOf(label: FollowUpLabel): string | undefined {
  const parsed = labelActionParamsSchema.safeParse({ label: label.label });
  return parsed.success ? undefined : (parsed.error.issues[0]?.message ?? "Name the label.");
}

function datasetIssueOf({
  datasetId,
  kept,
  datasets,
}: {
  datasetId: string;
  kept?: FollowUpDataset["kept"];
  datasets: readonly NamedRef[] | undefined;
}): string | undefined {
  if (!datasetId) return "Pick a dataset.";
  if (datasets && !datasets.some((dataset) => dataset.id === datasetId)) {
    return "The dataset this action added to was deleted. Pick another dataset.";
  }
  const entries = Object.values(keptMappingOf(kept)?.mapping ?? {});
  if (entries.length > 0 && entries.every(({ source }) => source === "")) {
    return "Pick a value for at least one column.";
  }
  return undefined;
}

/** Nothing picked, or a person or queue that is gone: one such name refuses the whole request. */
function annotationIssueOf({
  annotators,
  participants,
}: {
  annotators: readonly NamedRef[];
  participants: readonly NamedRef[] | undefined;
}): string | undefined {
  if (annotators.length === 0) return "Pick a person or a queue.";
  const known = participants && new Set(participants.map(({ id }) => id));
  const gone = known ? annotators.filter(({ id }) => !known.has(id)) : [];
  if (gone.length === 0) return undefined;
  const names = gone.map(({ name }) => name).join(", ");
  return `No longer here: ${names}. Pick another person or queue.`;
}

/** The issue of each ticked action that has no destination yet, or one that is gone. */
export function deriveFollowUpIssues({
  state,
  slackConnections,
  canEmail = true,
  allowsInsecureLocalUrls = false,
  datasets,
  participants,
}: {
  state: FollowUpBlockState;
  slackConnections: readonly SlackDestination[];
  canEmail?: boolean;
  /** The project's datasets once loaded; until then a picked dataset is taken as there. */
  datasets?: readonly NamedRef[] | undefined;
  /** The people and queues that can review, once loaded; until then a saved one is there. */
  participants?: readonly NamedRef[] | undefined;
  /** The server's dev switch: a webhook URL may then use http or a port. */
  allowsInsecureLocalUrls?: boolean;
}): FollowUpIssues {
  return {
    alert: state.alert.on
      ? deriveDeliveryIssue({
          draft: state.alert.delivery,
          slackConnections,
          canEmail,
          allowsInsecureLocalUrls,
        })
      : undefined,
    dataset: state.dataset.on ? datasetIssueOf({ ...state.dataset, datasets }) : undefined,
    label: state.label.on ? labelIssueOf(state.label) : undefined,
    annotation: state.annotation.on
      ? annotationIssueOf({ annotators: state.annotation.annotators, participants })
      : undefined,
  };
}

/** What a freshly ticked alert sends to: Slack or a webhook in place of an email it cannot send. */
export function tickedAlertDelivery({
  current,
  slackConnections,
  canEmail,
}: {
  current: NotifyDraft;
  slackConnections: readonly SlackDestination[];
  canEmail: boolean;
}): NotifyDraft {
  if (current.action !== "SEND_EMAIL") return current;
  if (canEmail && current.members.length > 0) return current;
  const slack = slackConnections[0];
  if (slack)
    return { action: "SEND_SLACK_MESSAGE", slackIntegrationId: slack.id, slackChannelId: "" };
  return canEmail ? current : { action: "SEND_WEBHOOK", url: "" };
}

/** Whether any ticked action blocks the save. */
export function hasFollowUpIssues(issues: FollowUpIssues): boolean {
  return Boolean(issues.alert || issues.dataset || issues.label || issues.annotation);
}
