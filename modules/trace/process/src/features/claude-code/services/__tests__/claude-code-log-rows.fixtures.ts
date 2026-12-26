import type { TraceLogRecordReader } from "../../rules/claude-code-log-enrichment.rules.ts";

type LogRow = Awaited<ReturnType<TraceLogRecordReader["getLogsByTraceId"]>>[number];

/** What Claude Code stores on a model call's span: whose text it is, and none of the text. */
export const CLAUDE_CALL_ATTRIBUTES = {
  request_id: "req_011CcuGBf1aBcDeFgHiJkLmN",
  query_source: "repl_main_thread",
};

/** The log records that hold that call's question and answer. */
export function claudeCallLogRows({
  question,
  answer,
}: {
  question: string;
  answer: string;
}): LogRow[] {
  const row = (attributes: Record<string, string>, timeUnixMs: number): LogRow => ({
    spanId: "77bb432be48046f6",
    timeUnixMs,
    body: attributes["event.name"] ?? "",
    attributes: { query_source: CLAUDE_CALL_ATTRIBUTES.query_source, ...attributes },
    resourceAttributes: { "langwatch.origin": "coding_agent" },
    scopeName: "com.anthropic.claude_code.events",
    scopeVersion: null,
  });
  const { request_id } = CLAUDE_CALL_ATTRIBUTES;

  return [
    row({ "event.name": "user_prompt", prompt: question }, 100),
    row({ "event.name": "assistant_response", request_id, response: answer }, 210),
  ];
}
