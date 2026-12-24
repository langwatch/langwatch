import {
  DROPPED_ATTRIBUTES_MARKER_MAX_KEYS,
  PRIVACY_DROPPED_ATTRIBUTES_MARKER_ATTR,
  PRIVACY_DROPPED_MARKER_ATTR,
  matchesAnyAttributePattern,
  type ChatArrayRoleStrip,
  type CompiledAttributeMatcher,
  type ResolvedDataPrivacy,
  type SpanContentDropResult,
} from "@langwatch/data-privacy-contract";
import { createLogger } from "@langwatch/observability";
import type { OtlpInstrumentationScope, OtlpSpan } from "@langwatch/otlp/trace-request";

import { stripToolsFromChatJson } from "../rules/tool-chat-content.rules.ts";
import {
  flatToolMessages,
  isFlatToolContentKey,
  isToolContentKey,
  isToolConversationKey,
  isToolSpan,
} from "../rules/tool-span-content.rules.ts";
import { ContentDropPolicyService } from "./content-drop-policy.service.ts";
import type { DataPrivacyResolutionService } from "./data-privacy-resolution.service.ts";

const logger = createLogger("langwatch:data-privacy:content-drop");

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
    instrumentationScope,
    projectId,
  }: {
    span: OtlpSpan;
    instrumentationScope: OtlpInstrumentationScope | null;
    projectId: string;
  }): Promise<SpanContentDropResult> {
    if (!this.options.nativePolicyEnforced) {
      return { ...EMPTY_DROP_RESULT };
    }

    try {
      const policy = await this.options.dataPrivacy.getResolvedForProject({ projectId });

      return this.stripSpanContent({ span, scopeName: instrumentationScope?.name, policy });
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
   * categories and custom attribute rules with separate markers. The scope's name
   * helps tell which SDK sent the span, and so whether it is a tool step.
   */
  stripSpanContent({
    span,
    scopeName = "",
    policy,
  }: {
    span: OtlpSpan;
    scopeName?: string;
    policy: ResolvedDataPrivacy;
  }): SpanContentDropResult {
    const droppedKeys = this.policies.droppedKeys(policy);
    const dropMatchers = this.policies.dropMatchers(policy);
    if (droppedKeys.size === 0 && dropMatchers.length === 0) {
      return { ...EMPTY_DROP_RESULT };
    }

    const tally: DropTally = { droppedCount: 0, droppedAttributeKeys: new Set<string>() };
    // System turns also live inside the captured input/output conversation, so
    // strip them from every surviving chat-message array. Done before
    // canonicalization can re-derive gen_ai.system_instructions from one.
    const roles = this.policies.rolesDroppedFromChatArrays(policy);
    // Read before the strip, which may remove the attributes that type the span.
    const dropsTools = policy.categories.tools.disposition === "drop";
    const onToolSpan = dropsTools && isToolSpan({ span, scopeName });
    const pass = (attributes: OtlpSpan["attributes"], eventName = ""): OtlpSpan["attributes"] => {
      const kept = this.stripKeys(attributes, { droppedKeys, dropMatchers }, tally);
      const withoutRoles = this.stripRoles(kept, roles, tally);

      return dropsTools
        ? this.stripToolContent(withoutRoles, { onToolSpan, eventName }, tally)
        : withoutRoles;
    };

    span.attributes = pass(span.attributes);
    for (const event of span.events) {
      event.attributes = pass(event.attributes, event.name);
    }

    const categories = this.policies.droppedCategories(policy);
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
      if (rules.droppedKeys.has(attr.key)) {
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

  /** Drop tool content from one attribute list: whole attributes, then the messages in the rest. */
  private stripToolContent(
    attributes: OtlpSpan["attributes"],
    context: { onToolSpan: boolean; eventName: string },
    tally: DropTally,
  ): OtlpSpan["attributes"] {
    const toolMessages = flatToolMessages(attributes);
    const kept = attributes.filter(
      ({ key }) =>
        !isToolContentKey({ key, ...context }) && !isFlatToolContentKey({ key, toolMessages }),
    );
    tally.droppedCount += attributes.length - kept.length;

    return this.stripConversations(
      kept,
      {
        isConversation: (key) =>
          this.policies.isChatArrayKey(key) ||
          isToolConversationKey({ key, eventName: context.eventName }),
        strip: stripToolsFromChatJson,
      },
      tally,
    );
  }

  /** Remove dropped message roles from every surviving conversation. */
  private stripRoles(
    attributes: OtlpSpan["attributes"],
    roles: ReadonlySet<string>,
    tally: DropTally,
  ): OtlpSpan["attributes"] {
    if (roles.size === 0) return attributes;

    return this.stripConversations(
      attributes,
      {
        isConversation: (key) => this.policies.isChatArrayKey(key),
        strip: (json) => this.policies.deriveRoleStrippedChatArrayJson(json, roles),
      },
      tally,
    );
  }

  /** Rewrite the conversations of an attribute list, leaving every other value as it is. */
  private stripConversations(
    attributes: OtlpSpan["attributes"],
    rule: {
      isConversation: (key: string) => boolean;
      strip: (json: string) => ChatArrayRoleStrip;
    },
    tally: DropTally,
  ): OtlpSpan["attributes"] {
    return attributes.map((attr) => {
      const stringValue = attr.value?.stringValue;
      if (typeof stringValue !== "string" || !rule.isConversation(attr.key)) {
        return attr;
      }

      const result = rule.strip(stringValue);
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
