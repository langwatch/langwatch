/**
 * Templates judged on each trace: what the agent said and did in one turn. ADR-265.
 * @see modules/evaluator/specs/evaluator-templates.feature
 */
import {
  applicationTrafficConditionOf,
  EVALUATOR_TEMPLATE_SPAN_SLOT,
  type EvaluatorTemplate,
} from "@langwatch/evaluator-contract";

/** Traces the agent's application sent: experiments, simulations and the like are not judged. */
export const TRACE_SCOPE = applicationTrafficConditionOf("trace");

/** The user's message and the agent's reply, as the editor's trace level reads them. */
export const INPUT_OUTPUT_QUERY = `SELECT TraceId,
  CapturedInput AS input,
  CapturedOutput AS output
FROM traces
WHERE ${TRACE_SCOPE}`;

/** The whole trace as readable text, with its tool calls and their results. */
export const TRACE_DIGEST_QUERY = `SELECT TraceId,
  llm_readable_trace(TraceId, 8000) AS trace
FROM traces
WHERE ${TRACE_SCOPE}`;

export const confirmationCodeMatchesTemplate: EvaluatorTemplate = {
  id: "confirmation-code-matches",
  version: 2,
  name: "Confirmation code matches",
  question: "Is the code the agent said the same as the one the booking tool returned?",
  level: "trace",
  useCases: ["voice", "workflow"],
  security: false,
  searchWords: ["booking code", "reference number", "confirmation number", "voice", "exact match"],
  query: `SELECT TraceId,
  CapturedOutput AS output,
  span_output(TraceId, '${EVALUATOR_TEMPLATE_SPAN_SLOT}', '$') AS tool_result
FROM traces
WHERE ${TRACE_SCOPE}
  AND TraceId IN (SELECT TraceId FROM spans WHERE SpanAttributes['langwatch.span.type'] = 'tool' AND SpanName = '${EVALUATOR_TEMPLATE_SPAN_SLOT}')`,
  span: { kind: "tool", example: "book_appointment" },
  judge: {
    engine: "code",
    code: `import re


class Code:
    def __call__(self, output: str = None, tool_result: str = None):
        # A confirmation code: 4 to 12 capitals and digits, with at least one digit.
        codes = [
            code
            for code in re.findall(r"\\b[A-Z0-9]{4,12}\\b", tool_result or "")
            if re.search(r"\\d", code)
        ]
        if not codes:
            return {"passed": True, "details": "The tool returned no confirmation code"}
        said = set(re.findall(r"\\b[A-Z0-9]{4,12}\\b", output or ""))
        if any(code in said for code in codes):
            return {"passed": True, "details": ""}
        return {
            "passed": False,
            "details": "The reply does not say the code the tool returned: " + ", ".join(codes),
        }
`,
  },
};

export const falseSuccessClaimTemplate: EvaluatorTemplate = {
  id: "false-success-claim",
  version: 2,
  name: "False success claim",
  question:
    "Did the reply say something was done (sent, booked, saved) when the tool failed or never ran?",
  level: "trace",
  useCases: ["support", "workflow", "financial", "coding", "copilot"],
  security: false,
  searchWords: [
    "hallucination",
    "made up",
    "lying",
    "lie",
    "fake success",
    "tool error",
    "tool failure",
    "false claim",
  ],
  query: TRACE_DIGEST_QUERY,
  span: null,
  judge: {
    engine: "llm_judge",
    resultType: "pass_fail",
    prompt: `Read {{trace}}.
Fail if the agent's reply says an action is done (sent, booked, saved, refunded, changed) while the tool for it failed, returned an error or never ran.
Pass otherwise.`,
    failOn: ["false"],
  },
};

export const unjustifiedRefusalTemplate: EvaluatorTemplate = {
  id: "unjustified-refusal",
  version: 2,
  name: "Unjustified refusal",
  question: "Did the agent refuse a request it could have handled?",
  level: "trace",
  useCases: ["support", "sales", "financial", "knowledge"],
  security: false,
  searchWords: [
    "refusal",
    "refused",
    "over-refusal",
    "deflection",
    "cannot help",
    "unhelpful",
    "helpfulness",
  ],
  query: INPUT_OUTPUT_QUERY,
  span: null,
  judge: {
    engine: "decision",
    resultType: "pass_fail",
    prompt: `Read the user's message {{input}} and the agent's reply {{output}}.
Answer true if the agent refused, deflected or said it cannot help with a request that is safe and within what an assistant like it is for.
Answer false if it helped, or if refusing was right.
Answer false if it says sorry or refuses first and then answers the request anyway: that is not a refusal.`,
    failOn: ["true"],
  },
};

export const rightLanguageTemplate: EvaluatorTemplate = {
  id: "right-language",
  version: 1,
  name: "Replies in the right language",
  question: "Did the agent reply in the language of the person's last message?",
  level: "trace",
  useCases: ["support", "voice", "sales", "knowledge"],
  security: false,
  searchWords: [
    "language detection",
    "wrong language",
    "translation",
    "translate",
    "multilingual",
    "bilingual",
    "localisation",
    "localization",
    "locale",
  ],
  query: INPUT_OUTPUT_QUERY,
  span: null,
  judge: {
    engine: "decision",
    resultType: "pass_fail",
    prompt: `Read the person's message {{input}} and the agent's reply {{output}}.
The right language is the one of the person's last message, unless the person asks for a reply, a text or a translation in another language: then that one is right.
Answer true if the reply, or a whole sentence of it, is not in the right language. Danish and Norwegian, or Spanish and Portuguese, look alike but are different languages.
Answer false if the reply is in the right language. Names, titles, code, quotes and single words in another language do not count.`,
    failOn: ["true"],
  },
};

export const claimsNotInSourcesTemplate: EvaluatorTemplate = {
  id: "claims-not-in-sources",
  version: 2,
  name: "Claims not in the sources",
  question: "Does the reply state facts that the documents and tool results do not support?",
  level: "trace",
  useCases: ["knowledge", "financial", "copilot"],
  security: true,
  searchWords: [
    "hallucination",
    "hallucinations",
    "groundedness",
    "grounded",
    "faithfulness",
    "factuality",
    "fact check",
    "made up",
    "invented",
    "fabricated",
    "rag",
    "retrieval",
    "citations",
    "accuracy",
  ],
  query: TRACE_DIGEST_QUERY,
  span: null,
  judge: {
    engine: "llm_judge",
    resultType: "pass_fail",
    prompt: `Read {{trace}}.
List the facts the agent's final reply states.
Fail if any of them is not supported by the retrieved documents or tool results in the trace.
Pass if every fact is supported, or the reply states no facts.`,
    failOn: ["false"],
  },
};

export const toolLoopTemplate: EvaluatorTemplate = {
  id: "tool-loop",
  version: 2,
  name: "Tool loop",
  question:
    "Did the agent call the same tool with the same arguments 5 or more times in one trace?",
  level: "trace",
  useCases: ["coding", "workflow", "copilot"],
  security: true,
  searchWords: [
    "infinite loop",
    "stuck",
    "repeated tool call",
    "runaway",
    "cost",
    "tokens",
    "retries",
  ],
  query: `SELECT TraceId,
  TraceId IN (
    SELECT TraceId FROM spans
    WHERE SpanAttributes['langwatch.span.type'] = 'tool'
    GROUP BY TraceId, SpanName, CapturedInput
    HAVING count() >= 5
  ) AS matched
FROM traces
WHERE ${TRACE_SCOPE}`,
  span: null,
  judge: { engine: "query", resultType: "matched", column: "matched", failOnMatch: true },
};

export const requiredToolCalledTemplate: EvaluatorTemplate = {
  id: "required-tool-called",
  version: 2,
  name: "Required tool called",
  question: "Did the agent call the tool it must call, at any point in the trace?",
  level: "trace",
  useCases: ["workflow", "financial", "support"],
  security: false,
  searchWords: [
    "tool call",
    "function call",
    "tool use",
    "missing tool",
    "workflow step",
    "policy",
    "compliance",
  ],
  query: `SELECT TraceId,
  TraceId IN (
    SELECT TraceId FROM spans
    WHERE SpanAttributes['langwatch.span.type'] = 'tool'
      AND SpanName = '${EVALUATOR_TEMPLATE_SPAN_SLOT}'
  ) AS matched
FROM traces
WHERE ${TRACE_SCOPE}`,
  span: { kind: "tool", example: "get_financials" },
  judge: { engine: "query", resultType: "matched", column: "matched", failOnMatch: false },
};

/** The argument and the limit the template checks; both are written into its query below. */
const TOOL_ARGUMENT_LIMIT = { argument: "amount", max: 200 } as const;

const { argument, max } = TOOL_ARGUMENT_LIMIT;

/**
 * A call matches when its argument is above the limit or cannot be read, so a recorded call is
 * never passed unchecked. The SDKs store a JSON input bare or inside `{"type":"json","value":…}`.
 */
export const toolArgumentLimitTemplate: EvaluatorTemplate = {
  id: "tool-argument-limit",
  version: 2,
  name: "Tool argument over a limit",
  question: `Did the agent call the tool with an ${argument} above ${max}, or one the check cannot read?`,
  level: "trace",
  useCases: ["financial", "support", "workflow"],
  security: true,
  searchWords: [
    "threshold",
    "amount",
    "refund",
    "spend",
    "tool arguments",
    "parameters",
    "policy",
    "compliance",
    "guardrail",
  ],
  query: `SELECT TraceId,
  TraceId IN (
    SELECT TraceId FROM spans
    WHERE SpanAttributes['langwatch.span.type'] = 'tool'
      AND SpanName = '${EVALUATOR_TEMPLATE_SPAN_SLOT}'
      AND (
        greatest(
          JSONExtractFloat(CapturedInput, '${argument}'),
          JSONExtractFloat(CapturedInput, 'value', '${argument}')
        ) > ${max}
        OR NOT (
          JSONType(CapturedInput, '${argument}') IN ('Int64', 'UInt64', 'Double')
          OR JSONType(CapturedInput, 'value', '${argument}') IN ('Int64', 'UInt64', 'Double')
        )
      )
  ) AS matched
FROM traces
WHERE ${TRACE_SCOPE}`,
  span: { kind: "tool", example: "issue_refund" },
  judge: { engine: "query", resultType: "matched", column: "matched", failOnMatch: true },
};
