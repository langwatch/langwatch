import type { z } from "zod";

type Subject = Readonly<{
  monitorId?: string | undefined;
  query?: string | undefined;
  evaluatorId?: string | undefined;
  evaluatorLabel?: string | undefined;
  evaluatorVersion?: number | undefined;
  evaluator?: unknown;
}>;

/** Refuses a body that names no query or judge, or names a judge twice, with what to send. */
export function refuseUnclearSubject({
  body,
  ctx,
  needsQuery,
  needsJudge,
}: {
  body: Subject;
  ctx: z.RefinementCtx;
  needsQuery: boolean;
  needsJudge: boolean;
}): void {
  const refuse = (path: keyof Subject, message: string) =>
    ctx.addIssue({ code: "custom", path: [path], message });
  const isSaved = body.monitorId !== undefined;
  if (needsQuery && !isSaved && body.query === undefined) {
    refuse("query", "Send monitorId for a saved online evaluation, or a query.");
  }
  const isNamed = body.evaluatorId !== undefined;
  const isInline = body.evaluator !== undefined;
  if (isNamed && isInline) refuse("evaluator", "Send evaluatorId or evaluator, not both.");
  if (needsJudge && !isSaved && !isNamed && !isInline) {
    refuse("evaluatorId", "Send evaluatorId for a saved evaluator, or evaluator to describe one.");
  }
  const { evaluatorLabel, evaluatorVersion } = body;
  if (evaluatorLabel !== undefined && evaluatorVersion !== undefined) {
    refuse("evaluatorVersion", "Send evaluatorLabel or evaluatorVersion, not both.");
  }
  const picksVersion = evaluatorLabel !== undefined || evaluatorVersion !== undefined;
  if (picksVersion && (isInline || (!isNamed && !isSaved))) {
    refuse("evaluatorId", "A label or a version needs a saved evaluator. Send evaluatorId.");
  }
}
