/**
 * The read-only tools of one agent judge run (ADR-293). The server binds every read to the run's
 * own project and its data privacy rules for an API key: no tool takes a project, and an address is
 * opened only when the judged content holds it word for word.
 * @see modules/evaluation/specs/online-evaluation-agent-judge.feature
 */
import type {
  AnalyticsApi,
  LangWatchQLProtections,
  LangWatchQLSchema,
} from "@langwatch/analytics-contract";
import type { AgentJudgeTool } from "@langwatch/evaluator-contract";
import { HandledError } from "@langwatch/handled-error";
import type { JudgeCallSignal, JudgeTool } from "@langwatch/model-provider-contract";
import { createLogger } from "@langwatch/observability";
import type { Protections, Span, TraceApi } from "@langwatch/trace-contract";
import { z } from "zod";

import type { EvaluationMediaLinkChannel } from "../../../channels/evaluation-media-link.channel.ts";
import {
  AGENT_JUDGE_ANSWER_CHARACTERS,
  AGENT_JUDGE_QUERY_ROWS,
  cutToEnds,
  hiddenPartsOf,
  rowsAnswerOf,
  searchedSpansOf,
  type SpanSearch,
  spanAnswerOf,
  spanListAnswerOf,
  viewAnswerOf,
  viewsTextOf,
} from "../../../rules/evaluation-agent-judge-answer.rules.ts";
import { judgePageOf } from "../../../rules/evaluation-agent-judge-page.rules.ts";
import {
  AGENT_JUDGE_MAX_TOOL_CALLS,
  linksOf,
} from "../../../rules/evaluation-agent-judge.rules.ts";

const logger = createLogger("langwatch:evaluation:agent-judge");

/** The most earlier traces of the conversation a run reads, and how much of them. */
const CONVERSATION_TRACES = 20;
const CONVERSATION_BYTES = 5 * 1024 * 1024;
/** The most pages one run opens, and the most each may hold. */
const MAX_LINKS = 3;
const LINK_BYTES = 1024 * 1024;

const spanInputSchema = z.object({
  span_id: z.string().describe("The span's id, as a search or the content gives it."),
});
const searchInputSchema = z.object({
  text: z
    .string()
    .optional()
    .describe("Text the span's name, input, output or error holds, in any case."),
  type: z
    .string()
    .optional()
    .describe('The span\'s type, such as "tool", "llm", "rag" or "agent".'),
  only_errors: z.boolean().optional().describe("Only the spans that failed."),
});
const viewInputSchema = z.object({ view: z.string().describe("The view's name.") });
const queryInputSchema = z.object({
  sql: z.string().describe("One SELECT statement in ClickHouse SQL."),
});
const linkInputSchema = z.object({
  url: z.string().describe("The address, exactly as the content writes it."),
});

/** A verdict's text reaches members who may not see costs, so no query of a judge reads one. */
function withoutCosts(protections: LangWatchQLProtections): LangWatchQLProtections {
  const permissions = protections.catalogue.permissions.filter((held) => held !== "cost:view");
  return { ...protections, canSeeCosts: false, catalogue: { permissions } };
}

/** The run's signal as the one a fetch or a query takes. */
function abortSignalOf(signal: JudgeCallSignal): AbortSignal {
  const controller = new AbortController();
  if (signal.aborted) controller.abort(signal.reason);
  signal.addEventListener("abort", () => controller.abort(signal.reason), { once: true });
  return controller.signal;
}

export type AgentJudgeToolsDeps = Readonly<{
  traces: Pick<
    TraceApi,
    "readTracesWithSpans" | "readThreadsTraces" | "resolveApiKeyProtections" | "recordSpan"
  >;
  analytics: Pick<
    AnalyticsApi,
    | "describeLangWatchQLSchema"
    | "executeLangWatchQL"
    | "mightJudgeLangWatchQL"
    | "resolveApiKeyRunCaller"
    | "resolveProjectProtections"
  >;
  links: EvaluationMediaLinkChannel;
}>;

/** One tool call as the run's spans keep it: never what the tool answered, only how much. */
export type AgentJudgeCall = Readonly<{ tool: string; asked: string; characters: number }>;

/** The tools of one run, and what its judge did with them. */
export type AgentJudgeToolbox = Readonly<{
  tools: JudgeTool[];
  /** Each call by the id the model gave it. */
  calls: ReadonlyMap<string, AgentJudgeCall>;
  /** The spans whose content the judge was shown. */
  shown: ReadonlySet<string>;
  /** What the project's rules hid from the span tools; empty when none was used. */
  hidden: ReadonlySet<string>;
}>;

type SpanReading = Readonly<{ spans: Span[]; protections: Protections }>;

type AgentJudgeRun = Readonly<{
  projectId: string;
  traceId: string;
  calls: Map<string, AgentJudgeCall>;
  shown: Set<string>;
  hidden: Set<string>;
}>;

export class EvaluationAgentJudgeToolsService {
  static create(deps: AgentJudgeToolsDeps): EvaluationAgentJudgeToolsService {
    return new EvaluationAgentJudgeToolsService(deps);
  }

  private constructor(private readonly deps: AgentJudgeToolsDeps) {}

  /** The tools the evaluator version names, for one run on one trace. */
  async open({
    projectId,
    traceId,
    names,
    content,
  }: {
    projectId: string;
    /** The judged trace; without one there are no spans to read. */
    traceId: string | undefined;
    names: readonly AgentJudgeTool[];
    /** What the judge is given to judge, whose addresses it may open. */
    content: unknown;
  }): Promise<AgentJudgeToolbox> {
    const calls = new Map<string, AgentJudgeCall>();
    const shown = new Set<string>();
    const hidden = new Set<string>();
    const run = { projectId, traceId: traceId ?? "", calls, shown, hidden };
    const tools = [
      ...(names.includes("spans") && traceId !== undefined ? this.spanTools(run) : []),
      ...(names.includes("lwql") ? await this.queryTools(run) : []),
      ...(names.includes("links") ? this.linkTools({ run, links: linksOf(content) }) : []),
    ];
    return { tools, calls, shown, hidden };
  }

  /** One tool, whose calls are counted and whose answers are cut to what a call can hold. */
  private toolOf<Schema extends z.ZodType>({
    run: { calls },
    name,
    description,
    inputSchema,
    answer,
  }: {
    run: AgentJudgeRun;
    name: string;
    description: string;
    inputSchema: Schema;
    answer: (input: z.infer<Schema>, signal: AbortSignal) => Promise<string> | string;
  }): JudgeTool {
    return {
      name,
      description,
      inputSchema,
      answer: async ({ id, input, signal }) => {
        if (calls.size >= AGENT_JUDGE_MAX_TOOL_CALLS) {
          return "No more tools can be called in this run. Submit your verdict.";
        }
        const asked = JSON.stringify(input) ?? "";
        calls.set(id, { tool: name, asked, characters: 0 });
        const text = cutToEnds({
          text: await answer(inputSchema.parse(input), abortSignalOf(signal)),
          max: AGENT_JUDGE_ANSWER_CHARACTERS,
        });
        calls.set(id, { tool: name, asked, characters: text.length });
        return text;
      },
    };
  }

  private spanTools(run: AgentJudgeRun): JudgeTool[] {
    let reading: Promise<SpanReading> | undefined;
    // Read once and only when a tool asks: both tools then answer from the same spans.
    const read = () => (reading ??= this.readSpans(run));
    return [
      this.toolOf({
        run,
        name: "get_span",
        description:
          "Reads one span of the judged trace or of an earlier trace of its conversation: " +
          "its input, output, error and timing.",
        inputSchema: spanInputSchema,
        answer: async ({ span_id: spanId }) => {
          const { spans, protections } = await read();
          const span = spans.find((candidate) => candidate.span_id === spanId);
          if (!span) return "There is no such span in the judged trace or its conversation.";
          run.shown.add(span.span_id);
          return spanAnswerOf({ span, protections });
        },
      }),
      this.toolOf({
        run,
        name: "search_spans",
        description:
          "Lists spans of the judged trace and of earlier traces of its conversation, with the " +
          "start of their input and output. Give no filter to list them all.",
        inputSchema: searchInputSchema,
        answer: async (search: SpanSearch) => {
          const { spans, protections } = await read();
          const found = searchedSpansOf({ spans, search });
          const answer = spanListAnswerOf({
            spans: found,
            judgedTraceId: run.traceId,
            protections,
          });
          for (const { span_id: spanId } of found) {
            if (answer.includes(spanId)) run.shown.add(spanId);
          }
          return answer;
        },
      }),
    ];
  }

  /** The judged trace's spans, and its conversation's, as an API key of the project sees them. */
  private async readSpans({ projectId, traceId, hidden }: AgentJudgeRun): Promise<SpanReading> {
    const protections = await this.deps.traces.resolveApiKeyProtections({
      projectId,
      principal: null,
    });
    for (const part of hiddenPartsOf(protections)) hidden.add(part);
    const [trace] = await this.deps.traces.readTracesWithSpans({
      projectId,
      traceIds: [traceId],
      protections,
    });
    const threadId = trace?.metadata?.thread_id;
    // A run can come long after its trace: a later turn is no part of what the agent knew.
    const startedBeforeMs = trace?.timestamps.started_at;
    const earlier = threadId
      ? await this.deps.traces.readThreadsTraces({
          projectId,
          threadIds: [threadId],
          protections,
          maxTraces: CONVERSATION_TRACES,
          maxBytesPerThread: CONVERSATION_BYTES,
          ...(startedBeforeMs === undefined ? {} : { startedBeforeMs }),
        })
      : [];
    const others = earlier.filter((other) => other.trace_id !== traceId);
    const spans = [...(trace ? [trace] : []), ...others].flatMap((read) => read.spans ?? []);
    return { spans, protections };
  }

  private async queryTools(run: AgentJudgeRun): Promise<JudgeTool[]> {
    const { projectId } = run;
    const [project, protections] = await Promise.all([
      this.deps.analytics.resolveApiKeyRunCaller({ projectId }),
      this.deps.analytics.resolveProjectProtections({ projectId }).then(withoutCosts),
    ]);
    const schema = await this.deps.analytics.describeLangWatchQLSchema({ projectId, protections });
    return [
      this.viewTool({ run, schema }),
      this.toolOf({
        run,
        name: "run_query",
        description:
          `Runs one LangWatchQL SELECT over this project's data and answers at most ` +
          `${AGENT_JUDGE_QUERY_ROWS} rows. Filter on the view's time column. The views:\n` +
          viewsTextOf(schema),
        inputSchema: queryInputSchema,
        answer: async ({ sql }, signal) => {
          if (this.deps.analytics.mightJudgeLangWatchQL({ sql })) {
            return "A query may not call a function that asks a model here. Leave it out.";
          }
          try {
            const result = await this.deps.analytics.executeLangWatchQL({
              project,
              protections,
              sql,
              rateBudget: "agent_judge",
              telemetry: { caller: "agent_judge" },
              signal,
            });
            for (const part of hiddenPartsOf(protections)) run.hidden.add(part);
            return rowsAnswerOf(result);
          } catch (error) {
            return refusalOf(error);
          }
        },
      }),
    ];
  }

  private viewTool({ run, schema }: { run: AgentJudgeRun; schema: LangWatchQLSchema }): JudgeTool {
    return this.toolOf({
      run,
      name: "describe_view",
      description: "Lists the columns of one view run_query can read, with an example query.",
      inputSchema: viewInputSchema,
      answer: ({ view }) => viewAnswerOf({ schema, name: view }),
    });
  }

  private linkTools({
    run,
    links,
  }: {
    run: AgentJudgeRun;
    links: ReadonlySet<string>;
  }): JudgeTool[] {
    let opened = 0;
    return [
      this.toolOf({
        run,
        name: "open_link",
        description: `Reads the text of a page the judged content links to. At most ${MAX_LINKS} pages.`,
        inputSchema: linkInputSchema,
        answer: async ({ url }, signal) => {
          if (!links.has(url)) {
            return "The judged content does not hold this address, so it was not opened.";
          }
          if (opened >= MAX_LINKS) return `Only ${MAX_LINKS} pages can be opened in a run.`;
          opened += 1;
          const read = await this.deps.links.read({ url, maxBytes: LINK_BYTES, signal });
          if (read.kind === "too_large") return "The page is over 1 MB, so it was not read.";
          const page = read.kind === "read" ? judgePageOf(read) : { kind: "not_text" as const };
          return page.kind === "text" ? page.text : "The page could not be read as text.";
        },
      }),
    ];
  }
}

/** Why a query was refused, when the judge can act on it; a failure of ours is thrown on. */
function refusalOf(error: unknown): string {
  if (!HandledError.isHandled(error) || error.httpStatus >= 500) throw error;
  logger.info({ code: error.code }, "An agent judge's query was refused");
  return `The query was refused: ${error.message}`;
}
