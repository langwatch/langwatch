import { jsonString, parseRunMetadata } from "./run-metadata.rules.ts";

/**
 * What a simulation run shows once traces it names were archived or deleted (ADR-217). A run all
 * of whose traces were removed is left out. One with some left keeps its scores, costs and counts,
 * and loses the removed turns and any prose that no single trace answers for.
 */

/** The run columns whose prose can quote any of the run's traces. */
interface UnattributedColumns {
  Metadata: string | null;
  Reasoning: string | null;
  Error: string | null;
  "Evaluations.Details"?: string[];
  "Evaluations.InputsJson"?: string[];
  "Criteria.Reasoning"?: string[];
}

/** The row with that prose blanked; scores, statuses, labels, costs and names stay. */
export function withoutUnattributedContent<Row extends UnattributedColumns>(row: Row): Row {
  return {
    ...row,
    Metadata: row.Metadata === null ? null : withoutUnattributedMetadata(row.Metadata),
    Reasoning: null,
    Error: null,
    "Evaluations.Details": [],
    "Evaluations.InputsJson": [],
    "Criteria.Reasoning": [],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** How a hook ended, without its trace, its data and its error text. */
function withoutHookContent(hook: unknown): unknown {
  if (!isRecord(hook)) return hook;
  const { traceId: _trace, state: _state, returned: _returned, error: _error, ...kept } = hook;
  return kept;
}

/** Every turn's score, without the attacker's hint about what the agent answered. */
function withoutHints(redTeam: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(redTeam.turnScores)) return redTeam;
  const scores: unknown[] = redTeam.turnScores;
  return {
    ...redTeam,
    turnScores: scores.map((scored) =>
      isRecord(scored) ? { turn: scored.turn, score: scored.score } : scored,
    ),
  };
}

/** The recording's link, the hooks' data and the red team hints go; every other key stays. */
function withoutUnattributedMetadata(raw: string): string {
  const metadata = parseRunMetadata(raw);
  if (!isRecord(metadata)) return "{}";
  const { audioUrl: _audioUrl, langwatch, ...rest } = metadata;
  if (!isRecord(langwatch)) return JSON.stringify(rest);

  const { hooks, redTeam } = langwatch;
  return JSON.stringify({
    ...rest,
    langwatch: {
      ...langwatch,
      ...(isRecord(hooks) && {
        hooks: Object.fromEntries(
          Object.entries(hooks).map(([name, hook]) => [name, withoutHookContent(hook)]),
        ),
      }),
      ...(isRecord(redTeam) && { redTeam: withoutHints(redTeam) }),
    },
  });
}

function hookTraceIds(metadata: string | null): string[] {
  const parsed = parseRunMetadata(metadata);
  return ["setup", "teardown"].map((hook) =>
    jsonString({ value: parsed, path: ["langwatch", "hooks", hook, "traceId"] }),
  );
}

/** What the SQL above answers, over a folded run, for the memory reads. */
export function readShownRun<
  Message extends { TraceId: string },
  Run extends { TraceIds: string[]; Messages: Message[]; Metadata: string | null },
>({
  run,
  removedTraceIds,
}: {
  run: Run;
  removedTraceIds: ReadonlySet<string>;
}): { isHidden: boolean; holdsRemovedTrace: boolean; run: Run } {
  const named = [...run.TraceIds, ...run.Messages.map((message) => message.TraceId)].filter(
    (traceId) => traceId !== "",
  );
  const isHidden = named.length > 0 && named.every((traceId) => removedTraceIds.has(traceId));
  const holdsRemovedTrace = [...named, ...hookTraceIds(run.Metadata)].some((traceId) =>
    removedTraceIds.has(traceId),
  );
  if (!holdsRemovedTrace) return { isHidden, holdsRemovedTrace, run };
  return {
    isHidden,
    holdsRemovedTrace,
    run: {
      ...run,
      TraceIds: run.TraceIds.filter((traceId) => !removedTraceIds.has(traceId)),
      Messages: run.Messages.filter(
        (message) => message.TraceId !== "" && !removedTraceIds.has(message.TraceId),
      ),
    },
  };
}
