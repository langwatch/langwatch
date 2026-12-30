/** Marks spans whose token usage restates model calls the trace already holds as spans. */

import { ATTR_KEYS } from "./attributeKeys.ts";
import type { AttributeCanonicaliser, ExtractorContext } from "./canonicalAttributes.ts";

type Restatement = "copy" | "report";

/** A shape of span whose usage restates calls, and what the fold does with it. */
interface RestatementShape {
  id: string;
  key: string;
  value: string;
  restatement: Restatement;
}

/**
 * AG2 writes each call's usage on a `record_usage` span beside its `chat` span: a copy.
 * An `invoke_agent` span carries the sum of its own calls: a report.
 * Spec: modules/trace/specs/agent-span-token-reports.feature.
 */
const RESTATEMENT_SHAPES: readonly RestatementShape[] = [
  { id: "ag2-usage-record", key: "ag2.span.type", value: "usage", restatement: "copy" },
  {
    id: "gen-ai-agent",
    key: ATTR_KEYS.GEN_AI_OPERATION_NAME,
    value: "invoke_agent",
    restatement: "report",
  },
];

const MARK_BY_RESTATEMENT: Record<Restatement, string> = {
  copy: ATTR_KEYS.LANGWATCH_RESERVED_SKIP_TOKEN_ACCUMULATION,
  report: ATTR_KEYS.LANGWATCH_RESERVED_USAGE_REPORT,
};

/** Every usage key the trace fold reads; cost is priced from these. */
const USAGE_KEYS = [
  ATTR_KEYS.GEN_AI_USAGE_INPUT_TOKENS,
  ATTR_KEYS.GEN_AI_USAGE_OUTPUT_TOKENS,
  ATTR_KEYS.GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS,
  "gen_ai.usage.cached_tokens",
  ATTR_KEYS.GEN_AI_USAGE_CACHE_CREATION_INPUT_TOKENS,
  ATTR_KEYS.GEN_AI_USAGE_REASONING_TOKENS,
];

export class UsageRestatementCanonicaliserService implements AttributeCanonicaliser {
  static create(): UsageRestatementCanonicaliserService {
    return new UsageRestatementCanonicaliserService();
  }

  private constructor() {}

  readonly id = "usage-restatement";

  apply(ctx: ExtractorContext): void {
    if (!USAGE_KEYS.some((key) => this.read(ctx, key) !== void 0)) {
      return;
    }

    const skip = this.read(ctx, ATTR_KEYS.LANGWATCH_RESERVED_SKIP_TOKEN_ACCUMULATION);
    if (skip === true || skip === "true") {
      return;
    }

    const shape = RESTATEMENT_SHAPES.find(
      (candidate) => this.read(ctx, candidate.key) === candidate.value,
    );
    if (shape === void 0) {
      return;
    }

    ctx.setAttr(MARK_BY_RESTATEMENT[shape.restatement], "true");
    ctx.recordRule(`${this.id}:${shape.id}`);
  }

  private read(ctx: ExtractorContext, key: string): unknown {
    return ctx.out[key] ?? ctx.bag.attrs.get(key);
  }
}
