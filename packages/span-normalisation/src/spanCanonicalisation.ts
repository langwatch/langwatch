import { AnthropicCanonicaliserService } from "./anthropic/anthropicCanonicaliser.ts";
import {
  type AttributeCanonicaliser,
  canonicalLogRecordStore,
  canonicalSpanStore,
  type ExtractorContext,
  type LogExtractorContext,
  remainingAttributes,
  remainingEvents,
} from "./canonicalAttributes.ts";
import { parseJsonStringValues } from "./canonicalJson.ts";
import type {
  CanonicalAttributes,
  CanonicalEvent,
  CanonicalSpanContext,
} from "./canonicalTypes.ts";
import { ClaudeCodeCanonicaliserService } from "./claude-code/claudeCodeCanonicaliser.ts";
import { CodexCanonicaliserService } from "./codex/codexCanonicaliser.ts";
import type { CodexScopes } from "./codex/codexSpan.ts";
import { CopilotCanonicaliserService } from "./copilotCanonicaliser.ts";
import { FallbackCanonicaliserService } from "./fallbackCanonicaliser.ts";
import { FreshInputCanonicaliserService } from "./freshInputCanonicaliser.ts";
import { GenAICanonicaliserService } from "./genAiCanonicaliser.ts";
import { GrokCanonicaliserService } from "./grokCanonicaliser.ts";
import { HaystackCanonicaliserService } from "./haystackCanonicaliser.ts";
import { canonicaliseLangWatchIdentity } from "./langwatch/langwatchIdentity.ts";
import { canonicaliseLangWatchMetadata } from "./langwatch/langwatchMetadata.ts";
import { canonicaliseLangWatchMetrics } from "./langwatch/langwatchMetrics.ts";
import { canonicaliseLangWatchValues } from "./langwatch/langwatchValue.ts";
import { LegacyOtelCanonicaliserService } from "./legacyOtelCanonicaliser.ts";
import { LogfireCanonicaliserService } from "./logfireCanonicaliser.ts";
import { MastraCanonicaliserService } from "./mastraCanonicaliser.ts";
import { OpenInferenceCanonicaliserService } from "./openinferenceCanonicaliser.ts";
import { PiCanonicaliserService } from "./piCanonicaliser.ts";
import { SpringAICanonicaliserService } from "./springAiCanonicaliser.ts";
import { StrandsCanonicaliserService } from "./strandsCanonicaliser.ts";
import { TraceloopCanonicaliserService } from "./traceloopCanonicaliser.ts";
import { UsageRestatementCanonicaliserService } from "./usageRestatementCanonicaliser.ts";
import { canonicaliseVercelCore } from "./vercel/vercelCore.ts";
import { canonicaliseVercelIO } from "./vercel/vercelIo.ts";
import { VertexAdkCanonicaliserService } from "./vertex-adk/vertexAdkCanonicaliser.ts";
import { VoltAgentCanonicaliserService } from "./voltagentCanonicaliser.ts";

export class LangWatchCanonicaliserService implements AttributeCanonicaliser {
  static create(): LangWatchCanonicaliserService {
    return new LangWatchCanonicaliserService();
  }

  private constructor() {}

  readonly id = "langwatch";

  apply(ctx: ExtractorContext): void {
    canonicaliseLangWatchIdentity(ctx);
    canonicaliseLangWatchMetadata(ctx);
    canonicaliseLangWatchValues(ctx);
    canonicaliseLangWatchMetrics(ctx);
  }
}

export class VercelCanonicaliserService implements AttributeCanonicaliser {
  static create(): VercelCanonicaliserService {
    return new VercelCanonicaliserService();
  }

  private constructor() {}

  readonly id = "vercel";

  apply(ctx: ExtractorContext): void {
    if (!canonicaliseVercelCore(ctx)) {
      return;
    }

    canonicaliseVercelIO(ctx);
  }
}

/** The canonicalisers in the order they run; the order is load-bearing. */
export function orderedSpanCanonicalisers({
  codexScopes,
}: {
  codexScopes: CodexScopes;
}): readonly AttributeCanonicaliser[] {
  return [
    LangWatchCanonicaliserService.create(),
    GenAICanonicaliserService.create(),
    // Reads the usage the GenAI pass canonicalised.
    AnthropicCanonicaliserService.create(),
    VertexAdkCanonicaliserService.create(),
    MastraCanonicaliserService.create(),
    VoltAgentCanonicaliserService.create(),
    OpenInferenceCanonicaliserService.create(),
    TraceloopCanonicaliserService.create(),
    VercelCanonicaliserService.create(),
    // Native CLI emitters can arrive as spans as well as log records.
    ClaudeCodeCanonicaliserService.create(),
    CodexCanonicaliserService.create({ scopes: codexScopes }),
    // Copilot adds its extras after GenAI establishes the standard attributes.
    CopilotCanonicaliserService.create(),
    // pi dual-writes the convention keys, so it too runs after GenAI and lifts
    // only what the conventions cannot name.
    PiCanonicaliserService.create(),
    GrokCanonicaliserService.create(),
    SpringAICanonicaliserService.create(),
    StrandsCanonicaliserService.create(),
    LogfireCanonicaliserService.create(),
    HaystackCanonicaliserService.create(),
    LegacyOtelCanonicaliserService.create(),
    FallbackCanonicaliserService.create(),
    // Reads the operation and usage every source above has canonicalised.
    UsageRestatementCanonicaliserService.create(),
    // Restates input counts that include the cache, once every source has named its buckets.
    FreshInputCanonicaliserService.create(),
  ];
}

export interface CanonicalisedSpanAttributes {
  attributes: CanonicalAttributes;
  events: CanonicalEvent[];
  appliedRules: string[];
}

/** Runs every canonicaliser over a span; unconsumed attributes survive under canonical ones. */
export function canonicaliseSpanAttributes({
  canonicalisers,
  spanAttributes,
  events,
  span,
}: {
  canonicalisers: readonly AttributeCanonicaliser[];
  spanAttributes: CanonicalAttributes;
  events: CanonicalEvent[];
  span: CanonicalSpanContext;
}): CanonicalisedSpanAttributes {
  const bag = canonicalSpanStore({ spanAttributes: parseJsonStringValues(spanAttributes), events });
  const out: ExtractorContext["out"] = {};
  const appliedRules: string[] = [];

  const recordRule = (ruleId: string) => appliedRules.push(ruleId);

  const setAttr = (key: string, value: unknown) => {
    if (value === null || value === void 0) {
      return;
    }

    out[key] = value;
  };

  const setAttrIfAbsent = (key: string, value: unknown) => {
    if (bag.attrs.has(key) || out[key] !== void 0) {
      return;
    }

    setAttr(key, value);
  };

  for (const canonicaliser of canonicalisers) {
    canonicaliser.apply({ bag, out, recordRule, span, setAttr, setAttrIfAbsent });
  }

  return {
    attributes: { ...remainingAttributes(bag.attrs), ...out },
    events: remainingEvents(bag.events),
    appliedRules,
  };
}

export interface CanonicalisedLogRecord {
  attributes: CanonicalAttributes;
  appliedRules: string[];
}

/** Runs every canonicaliser's log pass; only the canonical attributes are kept. */
export function canonicaliseLogRecord({
  canonicalisers,
  scopeName,
  body,
  attributes,
  resourceAttributes,
}: {
  canonicalisers: readonly AttributeCanonicaliser[];
  scopeName: string;
  body: string;
  attributes: CanonicalAttributes;
  resourceAttributes?: CanonicalAttributes;
}): CanonicalisedLogRecord {
  const bag = canonicalLogRecordStore({
    scopeName,
    body,
    attributes: parseJsonStringValues(attributes),
  });
  const out: LogExtractorContext["out"] = {};
  const appliedRules: string[] = [];

  const recordRule = (ruleId: string) => appliedRules.push(ruleId);
  const setAttr = (key: string, value: unknown) => {
    if (value === null || value === void 0) {
      return;
    }

    out[key] = value;
  };
  const setAttrIfAbsent = (key: string, value: unknown) => {
    if (out[key] !== void 0) {
      return;
    }

    setAttr(key, value);
  };

  for (const canonicaliser of canonicalisers) {
    canonicaliser.applyLog?.({
      bag,
      out,
      resourceAttributes,
      recordRule,
      setAttr,
      setAttrIfAbsent,
    });
  }

  return { attributes: out, appliedRules };
}
