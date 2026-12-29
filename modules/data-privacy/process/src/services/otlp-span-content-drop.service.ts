import {
  codingAgentSpanContentKeys,
  codingAgentSpanEventContentKeys,
} from "@langwatch/coding-agent-contract";
import {
  DROPPED_ATTRIBUTES_MARKER_MAX_KEYS,
  PRIVACY_DROPPED_ATTRIBUTES_MARKER_ATTR,
  PRIVACY_DROPPED_MARKER_ATTR,
  matchesAnyAttributePattern,
  type CompiledAttributeMatcher,
  type ContentCategory,
  type ResolvedDataPrivacy,
  type SpanContentDropResult,
  stripToolCallsFromConversationJson,
} from "@langwatch/data-privacy-contract";
import { createLogger } from "@langwatch/observability";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";

import { genAiEventTextKeys, operationNameOf } from "../rules/gen-ai-message-events.rules.ts";
import { isIndexedDroppedKey } from "../rules/otlp-content-strip.rules.ts";
import { indexedTurnMatcher } from "../rules/otlp-indexed-turns.rules.ts";
import {
  stripListConversations,
  stripToolCallsFromListValue,
} from "../rules/otlp-list-conversations.rules.ts";
import {
  eventReadingOf,
  isNumberedMessageRoot,
  isToolEventKey,
  type StepKind,
  stepKindOf,
  toolCallReadingOf,
  toolKeysOf,
} from "../rules/tool-call-positions.rules.ts";
import { ContentDropPolicyService } from "./content-drop-policy.service.ts";
import type { DataPrivacyResolutionService } from "./data-privacy-resolution.service.ts";

const logger = createLogger("langwatch:data-privacy:content-drop");

/** What the policy removes from each attribute list of one span, resolved once per span. */
type PassRules = Readonly<{
  droppedKeys: Set<string>;
  dropMatchers: CompiledAttributeMatcher[];
  categories: ContentCategory[];
  systemRoles: ReadonlySet<string>;
  /** Tool and function turns, removed only from numbered message attributes. */
  toolRoles: ReadonlySet<string>;
  dropsTools: boolean;
  step: StepKind;
}>;

/** What one strip removed so far, threaded through the two passes. */
type DropTally = { droppedCount: number; droppedAttributeKeys: Set<string> };

const EMPTY_DROP_RESULT: SpanContentDropResult = {
  droppedCount: 0,
  droppedCategories: [],
  droppedAttributeKeys: [],
};

interface OtlpSpanContentDropServiceOptions {
  /**
   * Resolves the scope's policy. Narrowed to the one question this service
   * asks — `DataPrivacyService` satisfies it, as does the resolution-only
   * service a process that cannot write a policy composes.
   */
  dataPrivacy: Pick<DataPrivacyResolutionService, "getResolvedForProject">;
  /**
   * The kill switch (`LANGWATCH_DATA_PRIVACY_ENFORCEMENT`). Off means the
   * span is stored whole, read-path visibility rules are the only
   * protection — ignoring this flag would drop content the operator hasn't asked for.
   */
  nativePolicyEnforced: boolean;
}

/**
 * Removes content at ingestion before the event is immutable; deliberately
 * fail-open: unresolved policies leave the span intact.
 */
export class OtlpSpanContentDropService {
  static create(options: OtlpSpanContentDropServiceOptions): OtlpSpanContentDropService {
    return new OtlpSpanContentDropService(options, ContentDropPolicyService.create());
  }

  private constructor(
    private readonly options: OtlpSpanContentDropServiceOptions,
    private readonly policies: ContentDropPolicyService,
  ) {}

  /**
   * Resolve the project's policy and apply it. Never throws: a resolution or
   * strip failure keeps the span's content and says so in the log.
   */
  async dropSpanContent({
    span,
    projectId,
  }: {
    span: OtlpSpan;
    projectId: string;
  }): Promise<SpanContentDropResult> {
    if (!this.options.nativePolicyEnforced) {
      return { ...EMPTY_DROP_RESULT };
    }

    try {
      const policy = await this.options.dataPrivacy.getResolvedForProject({ projectId });

      return this.stripSpanContent({ span, policy });
    } catch (error) {
      logger.error(
        { error, projectId },
        "data-privacy content drop skipped: policy resolution or strip failed; keeping span content intact (fail-open, still subject to read-time visibility)",
      );

      return { ...EMPTY_DROP_RESULT };
    }
  }

  /**
   * Strips every dropped content key from the span in place; marks dropped
   * categories and custom attribute rules with separate markers.
   */
  stripSpanContent({
    span,
    policy,
  }: {
    span: OtlpSpan;
    policy: ResolvedDataPrivacy;
  }): SpanContentDropResult {
    const droppedKeys = this.policies.droppedKeys(policy);
    const dropMatchers = this.policies.dropMatchers(policy);
    if (droppedKeys.size === 0 && dropMatchers.length === 0) {
      return { ...EMPTY_DROP_RESULT };
    }

    const tally: DropTally = { droppedCount: 0, droppedAttributeKeys: new Set<string>() };
    // System turns also live inside the captured input/output conversation, so strip them from
    // every surviving chat-message array, before canonicalization can re-derive
    // gen_ai.system_instructions from one. Tool calls go only where a convention puts them.
    const { roles, stripToolCalls: dropsTools } = this.policies.rolesDroppedFromChatArrays(policy);
    const categories = this.policies.droppedCategories(policy);
    const rules: PassRules = {
      droppedKeys,
      dropMatchers,
      categories,
      systemRoles: new Set([...roles].filter((role) => role === "system")),
      toolRoles: new Set([...roles].filter((role) => role !== "system")),
      dropsTools,
      // Read before the strip, which may remove the attributes that type the span.
      step: dropsTools ? this.stepKindOf(span) : "other",
    };

    const spanName = span.name;
    const operationName = operationNameOf(span);
    const spanKeys = codingAgentSpanContentKeys({ spanName });
    span.attributes = this.pass({ attributes: span.attributes, agentKeys: spanKeys, rules, tally });
    for (const event of span.events) {
      const agentKeys = {
        ...codingAgentSpanEventContentKeys({ spanName, eventName: event.name }),
        ...genAiEventTextKeys({ eventName: event.name, operationName }),
      };
      event.attributes = this.pass({
        attributes: event.attributes,
        agentKeys,
        eventName: event.name,
        rules,
        tally,
      });
    }

    for (const link of span.links) {
      link.attributes = this.pass({
        attributes: link.attributes,
        agentKeys: spanKeys,
        rules,
        tally,
      });
    }

    // Tool turns and calls in a list went by position in the pass, as their text does.
    tally.droppedCount += stripListConversations({
      span,
      isChatArrayKey: (key) => this.policies.isChatArrayKey(key),
      roles: rules.systemRoles,
      stripToolCalls: false,
    });
    const droppedKeyList = [...tally.droppedAttributeKeys];
    this.stampMarkers(span, categories, droppedKeyList);

    return {
      droppedCount: tally.droppedCount,
      droppedCategories: categories,
      droppedAttributeKeys: droppedKeyList,
    };
  }

  /** Drop the policy's exact catalog keys and its wildcard custom matches. */
  private stripKeys(
    attributes: OtlpSpan["attributes"],
    rules: { droppedKeys: Set<string>; dropMatchers: CompiledAttributeMatcher[] },
    tally: DropTally,
  ): OtlpSpan["attributes"] {
    return attributes.filter((attr) => {
      if (rules.droppedKeys.has(attr.key) || isIndexedDroppedKey(attr.key, rules.droppedKeys)) {
        tally.droppedCount++;

        return false;
      }

      if (matchesAnyAttributePattern(attr.key, rules.dropMatchers)) {
        tally.droppedCount++;
        tally.droppedAttributeKeys.add(attr.key);

        return false;
      }

      return true;
    });
  }

  /** One attribute list of the span, its events or its links, without what the policy drops. */
  private pass({
    attributes,
    agentKeys,
    eventName,
    rules,
    tally,
  }: {
    attributes: OtlpSpan["attributes"];
    agentKeys: Readonly<Record<string, readonly ContentCategory[]>>;
    eventName?: string;
    rules: PassRules;
    tally: DropTally;
  }): OtlpSpan["attributes"] {
    const { dropsTools, step } = rules;
    const keys = new Set(rules.droppedKeys);
    for (const [key, gates] of Object.entries(agentKeys)) {
      if (gates.some((gate) => rules.categories.includes(gate))) keys.add(key);
    }
    if (dropsTools) for (const key of toolKeysOf(step)) keys.add(key);

    const isInSystemTurn = indexedTurnMatcher({
      attributes,
      roles: rules.systemRoles,
      stripToolCalls: false,
    });
    const isInToolTurn = indexedTurnMatcher({
      attributes,
      roles: rules.toolRoles,
      stripToolCalls: dropsTools,
      isChatArrayKey: isNumberedMessageRoot,
    });
    const isToolEvent = (key: string) =>
      dropsTools && eventName !== undefined && isToolEventKey({ eventName, key, step });
    const turnsKept = attributes.filter(
      ({ key }) => !isInSystemTurn(key) && !isInToolTurn(key) && !isToolEvent(key),
    );
    tally.droppedCount += attributes.length - turnsKept.length;

    const kept = this.stripRoles(
      this.stripKeys(turnsKept, { droppedKeys: keys, dropMatchers: rules.dropMatchers }, tally),
      { roles: rules.systemRoles, stripToolCalls: false },
      tally,
    );

    return dropsTools ? this.stripToolCalls(kept, { step, eventName }, tally) : kept;
  }

  /** The step's kind; a span canonicalisation cannot read is no tool and no model step. */
  private stepKindOf(span: OtlpSpan): StepKind {
    try {
      return stepKindOf(span);
    } catch (error) {
      logger.warn({ error }, "data-privacy tool drop could not type the span; reading it as plain");

      return "other";
    }
  }

  /** Remove tool calls and results from the conversations a convention places on this list. */
  private stripToolCalls(
    attributes: OtlpSpan["attributes"],
    context: { step: StepKind; eventName: string | undefined },
    tally: DropTally,
  ): OtlpSpan["attributes"] {
    return attributes.map((attr) => {
      const json = attr.value?.stringValue;
      const reading =
        context.eventName === undefined
          ? toolCallReadingOf({ key: attr.key, step: context.step })
          : eventReadingOf({ eventName: context.eventName, key: attr.key, step: context.step });
      if (reading === "unread") return attr;
      if (typeof json !== "string") {
        const list = stripToolCallsFromListValue({ value: attr.value, reading });
        tally.droppedCount += list.removed;

        return list.removed === 0 ? attr : { ...attr, value: list.value };
      }

      const result = stripToolCallsFromConversationJson({ json, reading });
      if (result.kind === "unchanged") return attr;
      tally.droppedCount += result.removed;

      return { ...attr, value: { ...attr.value, stringValue: result.json } };
    });
  }

  /** Remove dropped message roles from every surviving conversation. */
  private stripRoles(
    attributes: OtlpSpan["attributes"],
    roleStrip: { roles: ReadonlySet<string>; stripToolCalls: boolean },
    tally: DropTally,
  ): OtlpSpan["attributes"] {
    if (roleStrip.roles.size === 0 && !roleStrip.stripToolCalls) {
      return attributes;
    }

    return attributes.map((attr) => {
      const stringValue = attr.value?.stringValue;
      if (!this.policies.isChatArrayKey(attr.key) || typeof stringValue !== "string") {
        return attr;
      }

      const result = this.policies.deriveRoleStrippedChatArrayJson(
        stringValue,
        roleStrip.roles,
        roleStrip.stripToolCalls,
      );
      if (result.kind === "unchanged") {
        return attr;
      }

      tally.droppedCount += result.removed;

      return { ...attr, value: { ...attr.value, stringValue: result.json } };
    });
  }

  /**
   * Stamp what was removed. A marker is the only evidence the pass ran, since
   * the pre-drop span is never stored, and the attribute marker carries key
   * NAMES only — never a value the policy just removed.
   */
  private stampMarkers(span: OtlpSpan, categories: string[], droppedAttributeKeys: string[]): void {
    const stamp = (key: string, value: string) => {
      span.attributes = span.attributes.filter((attr) => attr.key !== key);
      span.attributes.push({ key, value: { stringValue: value } });
    };

    if (categories.length > 0) {
      stamp(PRIVACY_DROPPED_MARKER_ATTR, categories.join(","));
    }

    if (droppedAttributeKeys.length > 0) {
      stamp(
        PRIVACY_DROPPED_ATTRIBUTES_MARKER_ATTR,
        droppedAttributeKeys.slice(0, DROPPED_ATTRIBUTES_MARKER_MAX_KEYS).join(","),
      );
    }
  }
}
