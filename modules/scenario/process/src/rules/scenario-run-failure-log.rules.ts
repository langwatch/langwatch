import {
  classifyScenarioInfraError,
  type ScenarioInfraErrorCode,
} from "@langwatch/scenario-contract";

const HTTP_STATUS = /\bHTTP (\d{3})\b/;

/**
 * What a log line says about a run's failure. The sentence can quote the agent's answer,
 * so it stays on the run; the line holds its code, the HTTP status it names and its length.
 */
export function scenarioRunFailureFacts({ error }: { error: string | undefined }): {
  errorCode: ScenarioInfraErrorCode;
  httpStatus?: number;
  errorLength: number;
} {
  const status = HTTP_STATUS.exec(error ?? "")?.[1];

  return {
    errorCode: classifyScenarioInfraError(error).code,
    ...(status ? { httpStatus: Number(status) } : {}),
    errorLength: error?.length ?? 0,
  };
}
