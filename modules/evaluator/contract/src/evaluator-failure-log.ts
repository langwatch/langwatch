import { HandledError } from "@langwatch/handled-error";

import { isCodeEvaluatorCheckType } from "./code-evaluator.ts";

/** What every evaluator failure log line names, so a burst of failures can be traced. */
export type EvaluatorFailureLogFields = {
  projectId: string;
  evaluatorId: string | undefined;
  evaluatorType: string;
  /** The engine kind the version names, else `code`, `workflow` or the `langevals` service. */
  engine: string;
  /** The runtime's own error type when the upstream named one, else the error's class name. */
  errorType: string;
  code?: string;
  /** The status the upstream (evaluator service, judge provider, engine) answered. */
  upstreamStatus?: number;
};

/** Which engine ran an evaluator: its version's own kind, else what its type routes to. */
export function evaluatorEngineNameOf({
  engine,
  evaluatorType,
}: {
  engine: { kind: string } | null | undefined;
  evaluatorType: string;
}): string {
  if (engine) return engine.kind;
  if (isCodeEvaluatorCheckType(evaluatorType)) return "code";
  if (evaluatorType.startsWith("custom/")) return "workflow";
  return "langevals";
}

/** The fields an evaluator failure is logged with, read off the error it failed with. */
export function evaluatorFailureLogFieldsOf({
  error,
  projectId,
  evaluatorId,
  evaluatorType,
  engine,
}: {
  error: unknown;
  projectId: string;
  evaluatorId: string | undefined;
  evaluatorType: string;
  engine: { kind: string } | null | undefined;
}): EvaluatorFailureLogFields {
  const meta = HandledError.isHandled(error) ? error.meta : {};
  const upstreamStatus = [meta.upstreamStatus, meta.httpStatus].find(
    (status): status is number => typeof status === "number",
  );
  const namedType = typeof meta.errorType === "string" ? meta.errorType : undefined;
  return {
    projectId,
    evaluatorId,
    evaluatorType,
    engine: evaluatorEngineNameOf({ engine, evaluatorType }),
    errorType: namedType ?? (error instanceof Error ? error.name : typeof error),
    ...(HandledError.isHandled(error) ? { code: error.code } : {}),
    ...(upstreamStatus === undefined ? {} : { upstreamStatus }),
  };
}
