import { isCodingAgentRecord, stripAgentPrefix } from "@langwatch/coding-agent-contract";
import {
  DROPPED_ATTRIBUTES_MARKER_MAX_KEYS,
  PRIVACY_DROPPED_ATTRIBUTES_MARKER_ATTR,
  PRIVACY_DROPPED_MARKER_ATTR,
  type ContentCategory,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";

import {
  dropFromRequestBody,
  dropFromResponseBody,
  dropToolCallsFromMessage,
} from "../rules/coding-agent-raw-body.rules.ts";
import {
  AGENT_METRIC_TEXT_KEYS,
  GEN_AI_TOOL_CALL_PATHS,
  logContentDrop,
} from "../rules/log-content-keys.rules.ts";
import {
  attributesDigest,
  descriptorText,
  keepSeriesApart,
  type MetricOwner,
  ownerDigest,
  pointIdentities,
  type SeriesNumbers,
} from "../rules/metric-point-identity.rules.ts";
import {
  type ContentStripRules,
  emptyTally,
  isUnknownRecord,
  type StripTally,
  stripAttributesOf,
  stripBodyValue,
} from "../rules/otlp-content-strip.rules.ts";
import { ContentDropPolicyService } from "./content-drop-policy.service.ts";
import type { DataPrivacyResolutionService } from "./data-privacy-resolution.service.ts";

interface OtlpRecordContentDropServiceOptions {
  dataPrivacy: Pick<DataPrivacyResolutionService, "getResolvedForProject">;
  /** The kill switch (`LANGWATCH_DATA_PRIVACY_ENFORCEMENT`): off stores records whole. */
  nativePolicyEnforced: boolean;
}

/** One project's policy, prepared for a request. */
type DropPlan = Readonly<{
  rules: ContentStripRules;
  /** For records that hold no AI content, where a plain `input` or `output` is not a prompt. */
  applicationRules: ContentStripRules;
  /** For a coding agent's records, where a plain `output` is a command's text. */
  agentRules: ContentStripRules;
  dropped: ReadonlySet<ContentCategory>;
}>;

function recordsOf(owner: unknown, field: string): Record<string, unknown>[] {
  if (!isUnknownRecord(owner)) return [];
  const list = owner[field];

  return Array.isArray(list) ? list.filter(isUnknownRecord) : [];
}

/** An OTLP value's text; empty when it holds none. */
function textOf(value: unknown): string {
  return isUnknownRecord(value) && typeof value.stringValue === "string" ? value.stringValue : "";
}

function scopeNameOf(scoped: Record<string, unknown>): string {
  return isUnknownRecord(scoped.scope) && typeof scoped.scope.name === "string"
    ? scoped.scope.name
    : "";
}

/** The event's names: its own field, and the `event.name` attribute older SDKs send. */
function eventNamesOf(log: Record<string, unknown>): string[] {
  const named = recordsOf(log, "attributes").find(({ key }) => key === "event.name");
  const own = typeof log.eventName === "string" ? log.eventName : "";

  return [...new Set([own, textOf(named?.value)])].filter((name) => name !== "");
}

/** An agent repeats the event's name as the body when it has nothing to say there. */
function isEventMarker(body: string, eventNames: readonly string[]): boolean {
  return eventNames.some((name) => stripAgentPrefix(body) === stripAgentPrefix(name));
}

/**
 * Removes dropped content from decoded OTLP logs and metrics in place, before anything is
 * stored. Unlike the span drop it fails closed: with no readable policy it throws, so the
 * caller stores nothing and the sender retries.
 */
export class OtlpRecordContentDropService {
  static create(options: OtlpRecordContentDropServiceOptions): OtlpRecordContentDropService {
    return new OtlpRecordContentDropService(options, ContentDropPolicyService.create());
  }

  private constructor(
    private readonly options: OtlpRecordContentDropServiceOptions,
    private readonly policies: ContentDropPolicyService,
  ) {}

  async dropLogContent({
    resourceLogs,
    projectId,
  }: {
    resourceLogs: readonly unknown[];
    projectId: string;
  }): Promise<void> {
    const plan = await this.planFor(projectId);
    if (!plan) return;
    const { rules } = plan;
    for (const resourceLog of resourceLogs.filter(isUnknownRecord)) {
      stripAttributesOf({ owner: resourceLog.resource, rules, tally: emptyTally() });
      for (const scopeLog of recordsOf(resourceLog, "scopeLogs")) {
        stripAttributesOf({ owner: scopeLog.scope, rules, tally: emptyTally() });
        for (const log of recordsOf(scopeLog, "logRecords")) {
          this.stripLog({ log, scopeName: scopeNameOf(scopeLog), plan });
        }
      }
    }
  }

  async dropMetricContent({
    resourceMetrics,
    projectId,
  }: {
    resourceMetrics: readonly unknown[];
    projectId: string;
  }): Promise<void> {
    const plan = await this.planFor(projectId);
    if (!plan) return;
    const { rules } = plan;
    const numbers: SeriesNumbers = new Map();
    for (const resourceMetric of resourceMetrics.filter(isUnknownRecord)) {
      const resourceSchemaUrl = resourceMetric.schemaUrl;
      const sent = attributesDigest(resourceMetric.resource);
      stripAttributesOf({ owner: resourceMetric.resource, rules, tally: emptyTally() });
      const left = attributesDigest(resourceMetric.resource);
      for (const scopeMetric of recordsOf(resourceMetric, "scopeMetrics")) {
        const original = ownerDigest({ resource: sent, resourceSchemaUrl, scopeMetric });
        stripAttributesOf({ owner: scopeMetric.scope, rules, tally: emptyTally() });
        const owner = {
          original,
          kept: ownerDigest({ resource: left, resourceSchemaUrl, scopeMetric }),
        };
        for (const metric of recordsOf(scopeMetric, "metrics")) {
          this.stripMetric({ metric, scopeName: scopeNameOf(scopeMetric), plan, owner, numbers });
        }
      }
    }
  }

  /** The policy as strip rules, or undefined when it drops nothing here. */
  private async planFor(projectId: string): Promise<DropPlan | undefined> {
    if (!this.options.nativePolicyEnforced) return undefined;
    const policy: ResolvedDataPrivacy = await this.options.dataPrivacy.getResolvedForProject({
      projectId,
    });
    if (!this.policies.dropsAnyContent(policy)) return undefined;
    const { roles, stripToolCalls } = this.policies.rolesDroppedFromChatArrays(policy);

    const rules: ContentStripRules = {
      droppedKeys: this.policies.droppedKeys(policy),
      dropMatchers: this.policies.dropMatchers(policy),
      isChatArrayKey: (key) => this.policies.isChatArrayKey(key),
      roles,
      stripToolCalls,
      stripRoles:
        roles.size > 0 || stripToolCalls
          ? (json) => this.policies.deriveRoleStrippedChatArrayJson(json, roles, stripToolCalls)
          : undefined,
    };
    // A plain field that merely looks like JSON would lose all of its text as a cut conversation.
    const isChatArrayKey = (key: string) => key.includes(".") && rules.isChatArrayKey(key);
    const namespacedKeys = [...rules.droppedKeys].filter((key) => key.includes("."));

    return {
      dropped: new Set(this.policies.droppedCategories(policy)),
      rules,
      applicationRules: { ...rules, droppedKeys: new Set(namespacedKeys), isChatArrayKey },
      agentRules: { ...rules, isChatArrayKey },
    };
  }

  private stripLog({
    log,
    scopeName,
    plan,
  }: {
    log: Record<string, unknown>;
    scopeName: string;
    plan: DropPlan;
  }): void {
    const tally = emptyTally();
    const eventNames = eventNamesOf(log);
    const content = logContentDrop({ scopeName, eventNames, dropped: plan.dropped });
    const aiRules = content.isAgent ? plan.agentRules : plan.rules;
    const rules = content.holdsAiContent ? aiRules : plan.applicationRules;
    for (const kind of content.rawBodies) {
      this.stripRawBody({ log, kind, eventNames, plan, tally });
    }
    stripAttributesOf({ owner: log, rules: withKeys(rules, content.keys), tally });

    if (content.dropsBody && log.body && !isEventMarker(textOf(log.body), eventNames)) {
      log.body = undefined;
      tally.droppedCount++;
    }
    if (content.dropsBodyToolCalls) this.stripMessageText({ log, tally });
    const bodyKeys = content.dropsBodyToolCalls ? GEN_AI_TOOL_CALL_PATHS : [];
    stripBodyValue({ body: log.body, rules: withKeys(rules, bodyKeys), tally });
    if (tally.droppedCount > 0) this.stampMarkers({ log, dropped: plan.dropped, tally });
  }

  /** The tool calls of a GenAI message whose body is JSON text rather than an object. */
  private stripMessageText({
    log,
    tally,
  }: {
    log: Record<string, unknown>;
    tally: StripTally;
  }): void {
    const result = dropToolCallsFromMessage(textOf(log.body));
    if (result.kind === "kept") return;
    tally.droppedCount++;
    log.body = result.kind === "removed" ? undefined : { stringValue: result.json };
  }

  /** The raw request or answer, on the `body` attribute or, from some emitters, as the body. */
  private stripRawBody({
    log,
    kind,
    eventNames,
    plan,
    tally,
  }: {
    log: Record<string, unknown>;
    kind: "request" | "response";
    eventNames: readonly string[];
    plan: DropPlan;
    tally: StripTally;
  }): void {
    const drop = kind === "request" ? dropFromRequestBody : dropFromResponseBody;
    const kept = (value: unknown): unknown => {
      const result = drop(textOf(value), plan.dropped);
      if (result.kind === "kept") return value;
      tally.droppedCount++;

      return result.kind === "removed" ? undefined : { stringValue: result.json };
    };
    log.attributes = recordsOf(log, "attributes").flatMap((attribute) => {
      if (attribute.key !== "body") return [attribute];
      const value = kept(attribute.value);

      return value === undefined ? [] : [{ ...attribute, value }];
    });
    if (log.body && !isEventMarker(textOf(log.body), eventNames)) log.body = kept(log.body);
  }

  private stripMetric({
    metric,
    scopeName,
    plan,
    owner,
    numbers,
  }: {
    metric: Record<string, unknown>;
    scopeName: string;
    plan: DropPlan;
    owner: MetricOwner;
    numbers: SeriesNumbers;
  }): void {
    const name = typeof metric.name === "string" ? metric.name : "";
    const isAgentMetric = isCodingAgentRecord({ scopeName, recordName: name });
    const holdsText = (["input", "output", "tools"] as const).some((c) => plan.dropped.has(c));
    const rules = isAgentMetric
      ? withKeys(plan.agentRules, holdsText ? AGENT_METRIC_TEXT_KEYS : [])
      : plan.applicationRules;
    const tally = emptyTally();
    stripAttributesOf({ owner: metric, rules, tally, field: "metadata" });
    for (const [kind, data] of Object.entries(metric)) {
      const points = recordsOf(data, "dataPoints");
      const identities = pointIdentities(points);
      for (const point of points) {
        stripAttributesOf({ owner: point, rules, tally });
        for (const exemplar of recordsOf(point, "exemplars")) {
          stripAttributesOf({ owner: exemplar, rules, tally, field: "filteredAttributes" });
        }
      }
      const descriptor = descriptorText({ metric, kind });
      keepSeriesApart({ owner, descriptor, points, identities, numbers });
    }
  }

  /** Says on the record what the policy removed, as the span drop does. */
  private stampMarkers({
    log,
    dropped,
    tally,
  }: {
    log: Record<string, unknown>;
    dropped: ReadonlySet<ContentCategory>;
    tally: StripTally;
  }): void {
    const customKeys = [...tally.droppedAttributeKeys].slice(0, DROPPED_ATTRIBUTES_MARKER_MAX_KEYS);
    const markers = [
      { key: PRIVACY_DROPPED_MARKER_ATTR, names: [...dropped] },
      { key: PRIVACY_DROPPED_ATTRIBUTES_MARKER_ATTR, names: customKeys },
    ].filter(({ names }) => names.length > 0);
    const others = recordsOf(log, "attributes").filter(
      ({ key }) => !markers.some((marker) => marker.key === key),
    );
    log.attributes = [
      ...others,
      ...markers.map(({ key, names }) => ({ key, value: { stringValue: names.join(",") } })),
    ];
  }
}

function withKeys(rules: ContentStripRules, keys: Iterable<string>): ContentStripRules {
  return { ...rules, droppedKeys: new Set([...rules.droppedKeys, ...keys]) };
}
