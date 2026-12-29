import { checkTriggerQuery } from "../langwatch-api-triggers.ts";
import { monitorToolError, monitorToolText, type MonitorToolResult } from "./create-monitor.ts";

/** Handles platform_check_trigger_query: the issues, or the newest traces the query matched. */
export async function handleCheckTriggerQuery(params: {
  query: string;
  monitorId?: string;
}): Promise<MonitorToolResult> {
  const check = await checkTriggerQuery(params);
  if (!check.valid) {
    const issues = check.issues.map(({ message, at }) => {
      const place = at ? ` (line ${at.line}, column ${at.column})` : "";
      return `- ${message}${place}`;
    });
    return monitorToolError(["The query cannot be saved.", ...issues].join("\n"));
  }
  return monitorToolText(["The query can be saved.", ...matchLines(check)].join("\n"));
}

const WHY_UNLISTED: Readonly<Record<string, string>> = {
  value: "- It reads one value, so it is an alert: send valueAlert with it.",
  trace_id: "- It does not select TraceId as it stands, so its matches cannot be listed.",
  permission:
    "- This API key may not read what the query reads, so its matches are not listed. That needs analytics:view, and evaluations:view for a query on evaluations.",
};

function matchLines({
  matches,
  matchesUnavailable,
}: Extract<Awaited<ReturnType<typeof checkTriggerQuery>>, { valid: true }>): string[] {
  if (matches === null) {
    return [WHY_UNLISTED[matchesUnavailable ?? ""] ?? "- Its matches cannot be listed."];
  }
  if (matches.traceIds.length === 0) return ["- It matched no trace in the last 7 days."];
  return [
    `- The newest ${matches.traceIds.length} it matched in the last 7 days${matches.hasMore ? ", of more" : ""}: ${matches.traceIds.join(", ")}`,
  ];
}
