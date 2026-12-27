import { detectCodingAgent } from "@langwatch/coding-agent-contract";
import {
  PRIVACY_DROPPED_MARKER_ATTR,
  type ContentCategory,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";

import { dropFromRequestBody, dropFromResponseBody } from "../rules/coding-agent-raw-body.rules.ts";
import {
  AGENT_METRIC_TEXT_KEYS,
  logContentDrop,
  rawBodyKindOf,
} from "../rules/log-content-keys.rules.ts";
import {
  type ContentStripRules,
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
type DropPlan = Readonly<{ rules: ContentStripRules; dropped: ReadonlySet<ContentCategory> }>;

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

/** The event's name from its own field, else from the `event.name` attribute older SDKs send. */
function eventNameOf(log: Record<string, unknown>): string {
  if (typeof log.eventName === "string" && log.eventName !== "") return log.eventName;
  const named = recordsOf(log, "attributes").find(({ key }) => key === "event.name");

  return textOf(named?.value);
}

/** An agent repeats the event's name as the body when it has nothing to say there. */
function isEventMarker(body: string, eventName: string): boolean {
  return eventName !== "" && (body === eventName || body.endsWith(`.${eventName}`));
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
      stripAttributesOf({ owner: resourceLog.resource, rules, tally: { droppedCount: 0 } });
      for (const scopeLog of recordsOf(resourceLog, "scopeLogs")) {
        stripAttributesOf({ owner: scopeLog.scope, rules, tally: { droppedCount: 0 } });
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
    for (const resourceMetric of resourceMetrics.filter(isUnknownRecord)) {
      stripAttributesOf({ owner: resourceMetric.resource, rules, tally: { droppedCount: 0 } });
      for (const scopeMetric of recordsOf(resourceMetric, "scopeMetrics")) {
        stripAttributesOf({ owner: scopeMetric.scope, rules, tally: { droppedCount: 0 } });
        for (const metric of recordsOf(scopeMetric, "metrics")) {
          this.stripMetric({ metric, scopeName: scopeNameOf(scopeMetric), plan });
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

    return {
      dropped: new Set(this.policies.droppedCategories(policy)),
      rules: {
        droppedKeys: this.policies.droppedKeys(policy),
        dropMatchers: this.policies.dropMatchers(policy),
        isChatArrayKey: (key) => this.policies.isChatArrayKey(key),
        stripRoles:
          roles.size > 0 || stripToolCalls
            ? (json) => this.policies.deriveRoleStrippedChatArrayJson(json, roles, stripToolCalls)
            : undefined,
      },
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
    const tally: StripTally = { droppedCount: 0 };
    const eventName = eventNameOf(log);
    const content = logContentDrop({ scopeName, eventName, dropped: plan.dropped });
    const rawBody = rawBodyKindOf(eventName);
    const keys = new Set(content.keys);
    if (rawBody !== "none") {
      // The payload has parts of several categories, so it is read rather than judged by its key.
      keys.delete("body");
      this.stripRawBody({ log, kind: rawBody, plan, tally });
    }
    stripAttributesOf({ owner: log, rules: withKeys(plan.rules, keys), tally });

    const isMarker = isEventMarker(textOf(log.body), eventName);
    if (rawBody === "none" && content.dropsBody && !isMarker && log.body) {
      log.body = undefined;
      tally.droppedCount++;
    }
    stripBodyValue({ body: log.body, rules: withKeys(plan.rules, content.bodyPaths), tally });
    if (tally.droppedCount > 0) this.stampMarker(log, plan.dropped);
  }

  /** The raw request or answer, on the `body` attribute or, from some emitters, as the body. */
  private stripRawBody({
    log,
    kind,
    plan,
    tally,
  }: {
    log: Record<string, unknown>;
    kind: "request" | "response";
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
    const isMarker = isEventMarker(textOf(log.body), eventNameOf(log));
    if (log.body && !isMarker) log.body = kept(log.body);
  }

  private stripMetric({
    metric,
    scopeName,
    plan,
  }: {
    metric: Record<string, unknown>;
    scopeName: string;
    plan: DropPlan;
  }): void {
    const name = typeof metric.name === "string" ? metric.name : "";
    const isAgentMetric = detectCodingAgent({ scopeName, recordName: name }) !== "unknown";
    const holdsText = (["input", "output", "tools"] as const).some((c) => plan.dropped.has(c));
    const rules = withKeys(plan.rules, isAgentMetric && holdsText ? AGENT_METRIC_TEXT_KEYS : []);
    const tally: StripTally = { droppedCount: 0 };
    stripAttributesOf({ owner: metric, rules, tally, field: "metadata" });
    for (const data of Object.values(metric)) {
      for (const point of recordsOf(data, "dataPoints")) {
        stripAttributesOf({ owner: point, rules, tally });
        for (const exemplar of recordsOf(point, "exemplars")) {
          stripAttributesOf({ owner: exemplar, rules, tally, field: "filteredAttributes" });
        }
      }
    }
  }

  /** Says on the record what the policy removed, as the span drop does. */
  private stampMarker(log: Record<string, unknown>, dropped: ReadonlySet<ContentCategory>): void {
    if (dropped.size === 0) return;
    const others = recordsOf(log, "attributes").filter(
      ({ key }) => key !== PRIVACY_DROPPED_MARKER_ATTR,
    );
    log.attributes = [
      ...others,
      { key: PRIVACY_DROPPED_MARKER_ATTR, value: { stringValue: [...dropped].join(",") } },
    ];
  }
}

function withKeys(rules: ContentStripRules, keys: Iterable<string>): ContentStripRules {
  return { ...rules, droppedKeys: new Set([...rules.droppedKeys, ...keys]) };
}
