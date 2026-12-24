/**
 * Step 4 of the hydration stage: one value per distinct key. Every value is a
 * thin call into a renderer the product already uses, so a query and the trace
 * drawer answer with the same text rather than two renderings that drift.
 * @see specs/lwql/app-functions.feature
 */

import {
  LangWatchQLAppFunctionHydrationFailedError,
  type LangWatchQLAppFunctionOption,
} from "@langwatch/analytics-contract";
import type { InstantEvalTranscriptFit } from "@langwatch/instant-eval-contract";
import type { Trace } from "@langwatch/trace-contract";

import type { LangWatchQLAppFunctionDefinition } from "../../app-functions/rules/langwatch-ql-app-function-shapes.rules.ts";
import { capLangWatchQLValue } from "../rules/langwatch-ql-hydration-assembly.rules.ts";
import {
  type LangWatchQLComputedValue,
  type LangWatchQLComputedValues,
  type LangWatchQLResolvedCall,
  LWQL_NOT_RESOLVED,
} from "../rules/langwatch-ql-hydration-plan.rules.ts";
import {
  computeMaxToolRepeats,
  computeToolNames,
  computeSpanOutput,
  firstUserText,
} from "../rules/langwatch-ql-hydration-spans.rules.ts";
import {
  orderThreadTraces,
  threadTraceIds,
  threadTracesUntil,
} from "../rules/langwatch-ql-hydration-threads.rules.ts";
import {
  LWQL_TRACES_PER_THREAD_CEILING,
  type LangWatchQLFetchedTraces,
} from "./langwatch-ql-hydration-read.service.ts";

/** Which side of a captured call a messages function answers with. */
type LangWatchQLMessagesSide = "both" | "input" | "output";

/** One named span's messages, and whether the trace holds that span at all. */
interface LangWatchQLRenderedSpanMessages {
  readonly isSpanPresent: boolean;
  readonly json: string | null;
}

/**
 * The renderings hydration asks the Trace peer for. Every one of them already
 * has a reader in the product — the drawer's transcript, the evaluators' span
 * digest, the export serialiser — and none is re-implemented here.
 */
export interface LangWatchQLTraceRenderer {
  /** The thread as one markdown transcript, the traces already ordered and cut. */
  renderThreadTranscript(input: {
    threadKey: string;
    traces: readonly Trace[];
    /** `conversation` for the chat-like transcript, `steps` for `llm_readable_thread`. */
    view: "conversation" | "steps";
    /** Absent for the unbounded `conversation`. */
    maxTokens?: number;
  }): Promise<string>;
  /** The trace as the LLM-readable span digest, under a token budget. */
  renderReadableTrace(input: { trace: Trace; maxTokens: number }): Promise<string>;
  /** The trace's chat messages as JSON; null when it carries no conversation. */
  renderTraceMessages(input: {
    trace: Trace;
    side: LangWatchQLMessagesSide;
  }): Promise<string | null>;
  renderSpanMessages(input: {
    trace: Trace;
    spanId: string;
  }): Promise<LangWatchQLRenderedSpanMessages>;
  /** The whole trace as one JSON object, spans included. */
  renderTraceJson(input: { trace: Trace }): Promise<string>;
}

/** The `side` each messages function answers with. */
const MESSAGES_SIDES: Readonly<Record<string, LangWatchQLMessagesSide>> = {
  llm_messages: "both",
  llm_input_messages: "input",
  llm_output_messages: "output",
};

/**
 * An option the validator already proved is a literal of the declared type,
 * re-checked loudly: a mismatch would otherwise reach a renderer as NaN and
 * produce a plausible wrong budget.
 */
function pickNumberOption({
  definition,
  options,
  at,
}: {
  definition: LangWatchQLAppFunctionDefinition;
  options: readonly LangWatchQLAppFunctionOption[];
  at: number;
}): number {
  const option = options[at];
  if (typeof option !== "number" || !Number.isFinite(option)) {
    throw new Error(
      `lwql hydration: "${definition.name}" needs a numeric option at position ${at}`,
    );
  }

  return option;
}

function stringOption({
  definition,
  options,
  at,
}: {
  definition: LangWatchQLAppFunctionDefinition;
  options: readonly LangWatchQLAppFunctionOption[];
  at: number;
}): string {
  const option = options[at];
  if (typeof option !== "string") {
    throw new Error(`lwql hydration: "${definition.name}" needs a string option at position ${at}`);
  }

  return option;
}

export class LangWatchQLHydrationComputeService {
  private constructor(private readonly renderer: LangWatchQLTraceRenderer) {}

  static create({
    renderer,
  }: {
    renderer: LangWatchQLTraceRenderer;
  }): LangWatchQLHydrationComputeService {
    return new LangWatchQLHydrationComputeService(renderer);
  }

  /**
   * The extraction functions' values, computed once per distinct key. An eval
   * function's value is a judgement, which is the caller's own business.
   */
  async computeValues({
    resolved,
    traces,
    maxHydratedValueBytes,
    judgeFits,
  }: {
    resolved: readonly LangWatchQLResolvedCall[];
    traces: LangWatchQLFetchedTraces;
    maxHydratedValueBytes: number;
    /** By output column: the judge's budget a judged conversation is re-rendered under. */
    judgeFits?: ReadonlyMap<string, InstantEvalTranscriptFit>;
  }): Promise<LangWatchQLComputedValues> {
    const computed = new Map<string, ReadonlyMap<string, LangWatchQLComputedValue>>();
    try {
      for (const entry of resolved) {
        if (entry.definition.kind !== "extraction") continue;
        const perKey = new Map<string, LangWatchQLComputedValue>();
        for (const [keyId, parts] of entry.keys) {
          perKey.set(
            keyId,
            capLangWatchQLValue({
              computed: await this.computeValue({
                definition: entry.definition,
                options: entry.call.options,
                parts,
                traces,
                judgeFit: judgeFits?.get(entry.call.column),
              }),
              maxBytes: maxHydratedValueBytes,
            }),
          );
        }
        computed.set(entry.call.column, perKey);
      }
    } catch (error) {
      throw new LangWatchQLAppFunctionHydrationFailedError({
        reasons: [error instanceof Error ? error : new Error(String(error))],
      });
    }

    return computed;
  }

  /** One key's value, for one extraction function called with these options. */
  async computeValue({
    definition,
    options,
    parts,
    traces,
    judgeFit,
  }: {
    definition: LangWatchQLAppFunctionDefinition;
    options: readonly LangWatchQLAppFunctionOption[];
    parts: readonly string[];
    traces: LangWatchQLFetchedTraces;
    judgeFit?: InstantEvalTranscriptFit;
  }): Promise<LangWatchQLComputedValue> {
    const [first, second] = parts;
    if (first === undefined) return LWQL_NOT_RESOLVED;

    if (definition.reads === "thread-trace-ids") {
      const traceIds =
        traces.traceIdsByThread.get(first) ??
        threadTraceIds({ traces: traces.byThread.get(first) ?? [] });
      if (traceIds.length === 0) return LWQL_NOT_RESOLVED;
      return { value: traceIds, isTruncated: false, isResolved: true };
    }

    if (definition.keyKind === "thread") {
      return this.#computeThreadValue({
        definition,
        options,
        threadKey: first,
        threadTraces: traces.byThread.get(first) ?? [],
        judgeFit,
      });
    }

    const trace = traces.byId.get(first);
    if (!trace) return LWQL_NOT_RESOLVED;

    return this.#computeTraceValue({ definition, options, trace, spanId: second });
  }

  async #computeThreadValue({
    definition,
    options,
    threadKey,
    threadTraces,
    judgeFit,
  }: {
    definition: LangWatchQLAppFunctionDefinition;
    options: readonly LangWatchQLAppFunctionOption[];
    threadKey: string;
    threadTraces: readonly Trace[];
    judgeFit?: InstantEvalTranscriptFit;
  }): Promise<LangWatchQLComputedValue> {
    if (threadTraces.length === 0) return LWQL_NOT_RESOLVED;
    const { name } = definition;
    if (name === "first_user_message") {
      return this.#computeFirstUserMessage({ traces: orderThreadTraces(threadTraces) });
    }
    const isSteps = name === "llm_readable_thread";
    const isBounded = name === "conversation_bounded" || isSteps;
    const ordered = threadTracesUntil({
      traces: orderThreadTraces(threadTraces),
      untilTraceId:
        name === "conversation_bounded" ? stringOption({ definition, options, at: 1 }) : "",
    });
    const transcript = await this.renderer.renderThreadTranscript({
      threadKey,
      traces: ordered,
      view: isSteps ? "steps" : "conversation",
      ...(isBounded ? { maxTokens: pickNumberOption({ definition, options, at: 0 }) } : {}),
    });

    if (name === "conversation" && judgeFit) {
      return this.#withinJudgeFit({ transcript, threadKey, traces: ordered, judgeFit });
    }

    return { value: transcript, isTruncated: false, isResolved: true };
  }

  /**
   * The first user text of the thread, oldest trace first. A trace with no captured input reads
   * its chosen LLM call's input messages, the fallback the transcript takes (ADR-136 section 7).
   */
  async #computeFirstUserMessage({
    traces,
  }: {
    traces: readonly Trace[];
  }): Promise<LangWatchQLComputedValue> {
    for (const trace of traces) {
      const captured = firstUserText(trace.input?.value);
      const text =
        captured !== ""
          ? captured
          : firstUserText(await this.renderer.renderTraceMessages({ trace, side: "input" }));
      if (text !== "") return { value: text, isTruncated: false, isResolved: true };
    }
    // A thread read cut at the ceiling may hold its first user message past the cut.
    if (traces.length >= LWQL_TRACES_PER_THREAD_CEILING) return LWQL_NOT_RESOLVED;
    return { value: null, isTruncated: false, isResolved: true };
  }

  /**
   * A judged conversation past the judge's budget, re-rendered through the bounded renderer
   * so both ends and a marker of the dropped turns survive instead of the judge's blind cut.
   * Measured at the judge's own ratio, the check it is about to make (main's withinJudgeBudget).
   */
  async #withinJudgeFit({
    transcript,
    threadKey,
    traces,
    judgeFit,
  }: {
    transcript: string;
    threadKey: string;
    traces: readonly Trace[];
    judgeFit: InstantEvalTranscriptFit;
  }): Promise<LangWatchQLComputedValue> {
    if (new TextEncoder().encode(transcript).length <= judgeFit.maxBytes) {
      return { value: transcript, isTruncated: false, isResolved: true };
    }
    const bounded = await this.renderer.renderThreadTranscript({
      threadKey,
      traces,
      view: "conversation",
      maxTokens: judgeFit.renderTokens,
    });

    return { value: bounded, isTruncated: true, isResolved: true };
  }

  async #computeTraceValue({
    definition,
    options,
    trace,
    spanId,
  }: {
    definition: LangWatchQLAppFunctionDefinition;
    options: readonly LangWatchQLAppFunctionOption[];
    trace: Trace;
    spanId: string | undefined;
  }): Promise<LangWatchQLComputedValue> {
    const { name } = definition;

    if (name === "llm_readable_trace") {
      const value = await this.renderer.renderReadableTrace({
        trace,
        maxTokens: pickNumberOption({ definition, options, at: 0 }),
      });
      return { value, isTruncated: false, isResolved: true };
    }

    if (name === "llm_messages_span") {
      if (spanId === undefined) return LWQL_NOT_RESOLVED;
      const rendered = await this.renderer.renderSpanMessages({ trace, spanId });
      return { value: rendered.json, isTruncated: false, isResolved: rendered.isSpanPresent };
    }

    if (name === "span_output") {
      return computeSpanOutput({
        trace,
        spanName: stringOption({ definition, options, at: 0 }),
        path: stringOption({ definition, options, at: 1 }),
      });
    }

    if (name === "max_tool_repeats") {
      return { value: computeMaxToolRepeats({ trace }), isTruncated: false, isResolved: true };
    }

    if (name === "tool_names") {
      return { value: computeToolNames({ trace }), isTruncated: false, isResolved: true };
    }

    if (name === "trace_json") {
      return {
        value: await this.renderer.renderTraceJson({ trace }),
        isTruncated: false,
        isResolved: true,
      };
    }

    const side = MESSAGES_SIDES[name];
    if (side === undefined) {
      throw new Error(`lwql hydration: no compute is wired for the app function "${name}"`);
    }

    return {
      value: await this.renderer.renderTraceMessages({ trace, side }),
      isTruncated: false,
      isResolved: true,
    };
  }
}
