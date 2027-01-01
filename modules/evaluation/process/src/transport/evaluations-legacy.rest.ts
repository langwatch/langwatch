/**
 * The public evaluation doors an already-released SDK calls, each at the bare
 * `/api/...` address it has always answered at, plus its `/api/v1` twin.
 * @see specs/monitors/guardrails-api-compatibility.feature
 */
import { promoteStoreFailure } from "@langwatch/api";
import { publicRoute } from "@langwatch/api/access";
import {
  apiErrorSchema,
  canonicalErrorFor,
  defineMiddlewareContext,
  defineRestRouter,
  legacyErrorOf,
  MANAGEMENT_API_VERSION,
  resolver,
  type RestAnswer,
  type RestEvent,
  type RestProtocolProducer,
} from "@langwatch/api/rest";
import type { PrincipalRef } from "@langwatch/authorization";
import {
  EvaluationApi,
  EngineNotRealtimeError,
  EvaluationReportUnavailableError,
  EvaluationResponseTimeoutError,
  EvaluatorMissingFieldError,
  evaluateBodySchema,
  evaluateErrorSchema,
  guardrailTimeoutFields,
  evaluateResponseSchema,
  deriveEvaluatorId,
  evaluationInputSchema,
  deriveEvaluatorResultCause,
  evaluatorResultErrorTextOf,
  evaluatorResultFailureOf,
  evaluatorCatalogueResponseSchema,
  evaluatorParamsSchema,
  guardrailCallCredentialSchema,
  guardrailInputSchema,
  getEvaluatorDataForParams,
  getEvaluatorIncludingCustom,
  hasNoVerdict,
  namespacedEvaluatorParamsSchema,
  paidBeforeFailureOf,
  type EvaluationDispatchData,
  type EvaluatorIncludingCustom,
  type EvaluationMonitorSummary,
  type EvaluationRESTParams,
  type EvaluationRESTResult,
  holdsKeyText,
  redactSecretFragments,
} from "@langwatch/evaluation-contract";
import {
  type AVAILABLE_EVALUATORS,
  EvaluatorInvalidConfigError,
  EvaluatorNotFoundError,
  EvaluatorWorkflowNotFoundError,
  evaluatorFailureLogFieldsOf,
  evaluatorSettingsSchemaFor,
  getEvaluatorDefaultSettings,
  isLlmJudgeEvaluator,
  PII_DETECTION_EVALUATOR,
  type CustomEvaluatorDefinition,
  type EvaluatorDefinition,
  type EvaluatorEngine,
  type EvaluatorTypes,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import {
  LEGACY_PAIRWISE_EVALUATOR_TYPE,
  resolveDispatchEvaluatorType,
} from "@langwatch/experiment-contract";
import { HandledError, ValidationError } from "@langwatch/handled-error";
import { generate } from "@langwatch/ksuid";
import { createLogger, withholdWhere } from "@langwatch/observability";
import { getOtelSpanContext } from "@langwatch/observability/context";
import { FeatureApiUnavailableError } from "@langwatch/process";
import { nowEpochMs, nowInstant, wholeTimerMs } from "@langwatch/time";
import { getWorkflowsRequiredFields } from "@langwatch/workflow-contract";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { ZodError as ZodErrorClass } from "zod";
import { fromZodError } from "zod-validation-error";

import { acceptsEventStream } from "../rules/evaluation-accept.rules.ts";
import {
  translateLegacyPairwisePayload,
  translateLegacyPairwiseSettings,
} from "../rules/evaluation-dispatch.rules.ts";
import {
  resultReasonFieldOf,
  deriveThrownFailureCause,
  type CausedEvaluationResult,
} from "../rules/evaluation-failure-cause.rules.ts";
import {
  exactCheckTimedOut,
  guardrailPassesWhenSkipped,
  guardrailPassesWhenUnrun,
} from "../rules/evaluation-guardrail.rules.ts";
import { buildEvaluatorCatalogue } from "../rules/evaluator-catalogue.rules.ts";
import {
  callSettingsOver,
  parseDispatchSettings,
  withSavedPiiSwitchesRead,
} from "../rules/evaluator-settings.rules.ts";
import {
  deriveStoredResultsEngine,
  findMissingGuardrailVariables,
  GUARDRAIL_CONTENT_HIDDEN,
  GUARDRAIL_COST_WAIT_MS,
  GUARDRAIL_DEADLINE_MS,
  GUARDRAIL_FLAG_WAIT_MS,
  GUARDRAIL_JUDGE_DEADLINE_MS,
  GUARDRAIL_NO_VERDICT,
  GUARDRAIL_RECORD_WAIT_MS,
  GUARDRAIL_SKIPPED,
  GUARDRAIL_TIMED_OUT,
  guardrailBodyOf,
  guardrailDataOf,
  guardrailNotJudgedBody,
  guardrailTimeoutResult,
  conversationFormOf,
  readsStoredConversation,
  withStoredConversation,
} from "../rules/guardrail-call.rules.ts";

const logger = createLogger("langwatch:evaluations-legacy");

/**
 * The ksuid prefixes an evaluation and a cost row are minted with. STATED here
 * rather than imported: the resource catalogue that names them is a browser
 * module, and a server package may not value-import one.
 */
const EVALUATION_KSUID_PREFIX = "eval";
const COST_KSUID_PREFIX = "cost";

/**
 * The model an evaluator falls back to when the project's cascade names none.
 * Same reason as the ksuid prefixes: the constants module is a browser one.
 */
const DEFAULT_MODEL = "openai/gpt-6-luna";
const DEFAULT_EMBEDDINGS_MODEL = "openai/text-embedding-3-small";

const EVALUATE_MAX_BYTES = 30 * 1024 * 1024;

const EVALUATION_REQUEST_ABORTED = "evaluation_request_aborted";

const STOPPED_WAITING = Symbol("the plain JSON caller stopped waiting");

/** A late verdict has nobody to resend it, so its publication is tried again after these waits. */
const LATE_REPORT_RETRY_DELAYS_MS = [1_000, 5_000, 15_000] as const;

const COST_NOT_RECORDED = "The evaluation ran, but its cost could not be recorded.";

/**
 * Every door here writes its own response: the bodies are the ones released
 * SDKs already parse, and a declared output schema would re-serialise them
 * through zod and drop whatever it does not name.
 */
const PRODUCES_JSON = "application/json";

const PRODUCES_EVENTS = "text/event-stream";

/** JSON by default; an event stream for a caller that asks, so a slow judge outlives a proxy. */
const EVALUATE_MEDIA_TYPES = [PRODUCES_JSON, PRODUCES_EVENTS] as const;

const LEGACY_PROTOCOL_REASON =
  "Released SDKs parse these doors' own statuses and bodies, refusals included";

/** One protocol answer, in the shape `c.json(body, status)` used to write. */
type LegacyAnswer = Readonly<{
  status: ContentfulStatusCode;
  mediaType: typeof PRODUCES_JSON;
  body: string;
}>;

function answer(body: unknown, status: number): LegacyAnswer {
  return {
    status: status as ContentfulStatusCode,
    mediaType: PRODUCES_JSON,
    body: JSON.stringify(body),
  };
}

/** The 504 envelope; a guardrail call's also carries the guardrail's `passed`. */
const evaluateTimeoutSchema = apiErrorSchema.safeExtend(guardrailTimeoutFields);

/** What every evaluate route documents; the three answer the same shapes. */
const EVALUATE_RESPONSES = {
  200: {
    description:
      "The evaluator ran, declined, or failed. Branch on `status`; in guardrail mode `passed` is set on all three.",
    content: {
      [PRODUCES_JSON]: { schema: resolver(evaluateResponseSchema) },
      [PRODUCES_EVENTS]: {
        schema: {
          type: "string",
          description:
            'For `Accept: text/event-stream`: one `result` event whose data is `{"status": <HTTP status>, "body": <the JSON answer>}`',
        },
      },
    },
  },
  400: {
    description:
      "The body was not valid JSON, failed validation, or omitted a field this evaluator requires",
    content: { [PRODUCES_JSON]: { schema: resolver(evaluateErrorSchema) } },
  },
  401: {
    description: "Missing or invalid API key",
    content: { [PRODUCES_JSON]: { schema: resolver(evaluateErrorSchema) } },
  },
  403: {
    description: "The API key lacks evaluations:create",
    content: { [PRODUCES_JSON]: { schema: resolver(evaluateErrorSchema) } },
  },
  404: {
    description: "No evaluator answers to that id",
    content: { [PRODUCES_JSON]: { schema: resolver(evaluateErrorSchema) } },
  },
  499: {
    description:
      "The request ended before the evaluator finished, because the caller left or a deploy cut it. Nothing was recorded; `kind` is `evaluation_request_aborted` and `retryable` is true, so send it again",
    content: { [PRODUCES_JSON]: { schema: resolver(evaluateErrorSchema) } },
  },
  504: {
    description:
      "A plain JSON call whose judge did not finish within 95 seconds; `code` is `evaluation_response_timeout`. The judge keeps going and its result may still be recorded. Send `Accept: text/event-stream` to wait for the grade. A guardrail call (the guardrails path, or `as_guardrail`) also carries `passed: false`, as any guardrail whose evaluator ran out of time; check the HTTP status before you read `passed`. Best effort: the same call sent again as plain JSON (a body with a declared size up to 1 MB, nested at most 100 levels) while that judge runs, or within 2 minutes of a verdict it reached, gets that verdict instead of a second judge; a resend still waiting when its own 95 seconds run out gets this 504 again. Sending it again with `Accept: text/event-stream` starts a new evaluation",
    content: { [PRODUCES_JSON]: { schema: resolver(evaluateTimeoutSchema) } },
  },
} as const;

/**
 * The catalogue, built once. Deriving JSON Schema over ~40 settings schemas is
 * not free, and the answer is the same for every caller on every request.
 */
let evaluatorCatalogue: Record<string, unknown> | undefined;

/** The legacy SDK doors kept their paths when experiment took `/api/evaluations` (§8, R10). */
const EXPERIMENT_NAMESPACE = {
  owner: "experiment",
  reason: "released SDKs call the legacy evaluation doors at their original paths",
  deprecate: "move under a namespace evaluation owns in the next API version",
} as const;

/** Who the call's key stands for: a guardrail reads its thread's conversation as that key may. */
export const guardrailCallCredential = defineMiddlewareContext(
  "guardrailCallCredential",
  guardrailCallCredentialSchema,
);

/** Running an evaluator records a result, so it asks `evaluations:create` on every door. */
export const evaluationsLegacyRest = defineRestRouter(EvaluationApi)
  .withNamespace("evaluations-legacy")
  .withVersion(MANAGEMENT_API_VERSION)
  // `/api` with no version namespace: these five paths are the ones a released
  // SDK already calls, and a version guard here would claim every other
  // family's URL under the same prefix.
  .withAddressing("literal", { v1Twin: true })

  .get("/api/evaluations/list", "getApiEvaluationsList")
  .withSharedPath(EXPERIMENT_NAMESPACE)
  .withAccess(
    publicRoute({
      reason: "static evaluator catalogue; the same list for every caller, no project data",
    }),
  )
  .withResponse("protocol", { produces: PRODUCES_JSON, because: LEGACY_PROTOCOL_REASON })
  .withDocs({
    summary: "List the built-in evaluators",
    description:
      "List every evaluator this server ships with, along with the `data` fields each one needs and the settings it accepts. The keys of `evaluators` are the ids you put in the evaluate path. The list is the same for every caller and needs no credential.",
    tags: ["Evaluations"],
    responses: {
      200: {
        description: "The evaluator catalogue",
        content: {
          [PRODUCES_JSON]: { schema: resolver(evaluatorCatalogueResponseSchema) },
        },
      },
    },
  })
  .handle(({ response }) => {
    evaluatorCatalogue ??= buildEvaluatorCatalogue();

    return response.write(answer({ evaluators: evaluatorCatalogue }, 200));
  })

  .post("/api/evaluations/:evaluator/evaluate", "postApiEvaluationsByEvaluatorEvaluate")
  .spends()
  .runsCode()
  .keepsRecords()
  .withoutAudit("run, not a change")
  .withSharedPath(EXPERIMENT_NAMESPACE)
  .withParams(evaluatorParamsSchema)
  .withInput(evaluateBodySchema, { mediaType: PRODUCES_JSON, mismatch: "malformed_request" })
  .withPermission("evaluations:create", {
    legacyKey: ["legacy_project_key_evaluations", "legacy_project_key_experiments"],
  })
  .withPermissionWhenPresent({
    field: "thread_id",
    permission: "traces:view",
    askedBy: "handler",
  })
  .withBodyLimit({ maxBytes: EVALUATE_MAX_BYTES })
  .withResponse("protocol", {
    produces: EVALUATE_MEDIA_TYPES,
    because: LEGACY_PROTOCOL_REASON,
  })
  .withMiddlewareContext(guardrailCallCredential)
  .withDocs({
    summary: "Run an evaluator",
    requestBody: { schema: evaluationInputSchema },
    description:
      'Run one evaluator over a single input and get its score back. Built-in evaluators whose id has two segments, such as `ragas/faithfulness`, are addressed with the two-segment form of this path. Bodies up to 30MB are accepted. A caller that sends `Accept: text/event-stream` gets an event stream instead: a comment line every 25 seconds while the evaluator runs, then one `result` event whose data is `{"status": <evaluation status>, "body": <the JSON answer>}`. Once the stream is open the response is HTTP 200, and every outcome arrives as the `status` inside the event, including the evaluator input checks (a 400 for invalid settings, data or a missing required field) and any failure. Framework refusals (authentication, body limit, a body that is not JSON) answer as a normal HTTP 4xx before the stream starts, so check the HTTP status before you parse events. Use it when a proxy between you and LangWatch closes requests that stay silent for long. A plain JSON call waits at most 95 seconds for the judge, then answers 504 `evaluation_response_timeout`; the judge keeps going and its result may still be recorded.',
    tags: ["Evaluations"],
    responses: EVALUATE_RESPONSES,
  })
  .handle(
    (
      { app, input: { evaluator, ...body }, scope, request, response, askFieldPermission },
      { principal },
    ) => {
      const asGuardrail = Boolean(body.as_guardrail);

      return answerEvaluation({
        request,
        response,
        guardrail: asGuardrail ? { evaluatorType: evaluator } : undefined,
        call: {
          app,
          projectId: scope.id,
          evaluatorSlug: evaluator,
          asGuardrail: asGuardrail,
          body,
          askToReadThread: () => askFieldPermission("thread_id"),
        },
        run: (wait) =>
          handleEvaluatorCall({
            app,
            body,
            projectId: scope.id,
            evaluatorSlug: evaluator,
            asGuardrail,
            principal,
            askToReadThread: () => askFieldPermission("thread_id"),
            wait,
          }),
      });
    },
  )

  .post(
    "/api/evaluations/:evaluator/:subpath/evaluate",
    "postApiEvaluationsByEvaluatorBySubpathEvaluate",
  )
  .spends()
  .runsCode()
  .keepsRecords()
  .withoutAudit("run, not a change")
  .withSharedPath(EXPERIMENT_NAMESPACE)
  .withParams(namespacedEvaluatorParamsSchema)
  .withInput(evaluateBodySchema, { mediaType: PRODUCES_JSON, mismatch: "malformed_request" })
  .withPermission("evaluations:create", {
    legacyKey: ["legacy_project_key_evaluations", "legacy_project_key_experiments"],
  })
  .withPermissionWhenPresent({
    field: "thread_id",
    permission: "traces:view",
    askedBy: "handler",
  })
  .withBodyLimit({ maxBytes: EVALUATE_MAX_BYTES })
  .withResponse("protocol", {
    produces: EVALUATE_MEDIA_TYPES,
    because: LEGACY_PROTOCOL_REASON,
  })
  .withMiddlewareContext(guardrailCallCredential)
  .withDocs({
    summary: "Run a namespaced evaluator",
    requestBody: { schema: evaluationInputSchema },
    description:
      "Run one evaluator whose id has two segments, such as `ragas/faithfulness` or `langevals/valid_format`. Identical to the single-segment form in every other respect; the id is simply split across two path segments.",
    tags: ["Evaluations"],
    responses: EVALUATE_RESPONSES,
  })
  .handle(
    (
      { app, input: { evaluator, subpath, ...body }, scope, request, response, askFieldPermission },
      { principal },
    ) => {
      const asGuardrail = Boolean(body.as_guardrail);

      return answerEvaluation({
        request,
        response,
        guardrail: asGuardrail ? { evaluatorType: `${evaluator}/${subpath}` } : undefined,
        call: {
          app,
          projectId: scope.id,
          evaluatorSlug: `${evaluator}/${subpath}`,
          asGuardrail: asGuardrail,
          body,
          askToReadThread: () => askFieldPermission("thread_id"),
        },
        run: (wait) =>
          handleEvaluatorCall({
            app,
            body,
            projectId: scope.id,
            evaluatorSlug: `${evaluator}/${subpath}`,
            asGuardrail,
            principal,
            askToReadThread: () => askFieldPermission("thread_id"),
            wait,
          }),
      });
    },
  )

  .post("/api/guardrails/:evaluator/evaluate", "postApiGuardrailsByEvaluatorEvaluate")
  .spends()
  .runsCode()
  .keepsRecords()
  .withoutAudit("run, not a change")
  .withParams(evaluatorParamsSchema)
  .withInput(evaluateBodySchema, { mediaType: PRODUCES_JSON, mismatch: "malformed_request" })
  .withPermission("evaluations:create", { legacyKey: "legacy_project_key_evaluations" })
  .withPermissionWhenPresent({
    field: "thread_id",
    permission: "traces:view",
    askedBy: "handler",
  })
  .withBodyLimit({ maxBytes: EVALUATE_MAX_BYTES })
  .withResponse("protocol", {
    produces: EVALUATE_MEDIA_TYPES,
    because: LEGACY_PROTOCOL_REASON,
  })
  .withMiddlewareContext(guardrailCallCredential)
  .withDocs({
    summary: "Run an evaluator as a guardrail",
    requestBody: { schema: guardrailInputSchema },
    description:
      "Run an evaluator inline and gate on one boolean. Same call as the evaluate path with `as_guardrail` set: every outcome carries `passed`, so check `passed` and let the request through only when it is true. The body carries the evaluator's variables under `data`. A skipped or failed evaluator answers `passed: true`, except PII detection that failed, any evaluator that ran out of time, and one this server cannot run, such as a judge or code without the NLP service, which answer `passed: false`; a plain JSON call whose judge is still working after 95 seconds answers 504 `evaluation_response_timeout` with `passed: false`, so check the HTTP status before you read `passed`. While online evaluations run on the new editor, an evaluation that reads stored traces answers `passed: false` with the code `engine_not_realtime`. A project with `release_guardrails_block_unjudged` on, which is off by default, blocks what was not judged: the call answers within 30 seconds, and an evaluator that skips, fails, misses a variable or runs out of time answers `passed: false` with a `code`. Its variables can then be top-level keys too, and an optional `thread_id` fills `conversation` with the thread's stored traces. PII detection that is not paid for or has no PII model on the server, or whose guardrails are all switched off, answers `status: \"skipped\"` with `passed: true` either way, and its text goes through unchecked. So does a check by a retired `azure/*` or `openai/moderation` id whose keys were never set up. When you need a completed check, also read `status`.",
    tags: ["Evaluations"],
    responses: EVALUATE_RESPONSES,
  })
  .handle(
    (
      { app, input: { evaluator, ...body }, scope, request, response, askFieldPermission },
      { principal },
    ) =>
      answerEvaluation({
        request,
        response,
        guardrail: { evaluatorType: evaluator },
        call: {
          app,
          projectId: scope.id,
          evaluatorSlug: evaluator,
          asGuardrail: true,
          body,
          askToReadThread: () => askFieldPermission("thread_id"),
        },
        run: (wait) =>
          handleEvaluatorCall({
            app,
            body,
            projectId: scope.id,
            evaluatorSlug: evaluator,
            asGuardrail: true,
            principal,
            askToReadThread: () => askFieldPermission("thread_id"),
            wait,
          }),
      }),
  )

  .post(
    "/api/guardrails/:evaluator/:subpath/evaluate",
    "postApiGuardrailsByEvaluatorBySubpathEvaluate",
  )
  .spends()
  .runsCode()
  .keepsRecords()
  .withoutAudit("run, not a change")
  .withParams(namespacedEvaluatorParamsSchema)
  .withInput(evaluateBodySchema, { mediaType: PRODUCES_JSON, mismatch: "malformed_request" })
  .withPermission("evaluations:create", { legacyKey: "legacy_project_key_evaluations" })
  .withPermissionWhenPresent({
    field: "thread_id",
    permission: "traces:view",
    askedBy: "handler",
  })
  .withBodyLimit({ maxBytes: EVALUATE_MAX_BYTES })
  .withResponse("protocol", {
    produces: EVALUATE_MEDIA_TYPES,
    because: LEGACY_PROTOCOL_REASON,
  })
  .withMiddlewareContext(guardrailCallCredential)
  .withDocs({
    summary: "Run a saved or namespaced evaluator as a guardrail",
    requestBody: { schema: guardrailInputSchema },
    description:
      "Run a saved evaluator (`evaluators/refund-policy`, or `evaluators/refund-policy:production` for the version a label points at) or a built-in one whose id has two segments (`presidio/pii_detection`) as a guardrail. Identical to the single-segment form in every other respect.",
    tags: ["Evaluations"],
    responses: EVALUATE_RESPONSES,
  })
  .handle(
    (
      { app, input: { evaluator, subpath, ...body }, scope, request, response, askFieldPermission },
      { principal },
    ) =>
      answerEvaluation({
        request,
        response,
        guardrail: { evaluatorType: `${evaluator}/${subpath}` },
        call: {
          app,
          projectId: scope.id,
          evaluatorSlug: `${evaluator}/${subpath}`,
          asGuardrail: true,
          body,
          askToReadThread: () => askFieldPermission("thread_id"),
        },
        run: (wait) =>
          handleEvaluatorCall({
            app,
            body,
            projectId: scope.id,
            evaluatorSlug: `${evaluator}/${subpath}`,
            asGuardrail: true,
            principal,
            askToReadThread: () => askFieldPermission("thread_id"),
            wait,
          }),
      }),
  )

  .build();

// ============ The three evaluate doors ============

/**
 * The JSON answer, or for a caller that asks for an event stream, the same
 * answer as one `result` event once the run settles. The framework keeps the
 * stream alive meanwhile, which is what lets a slow judge outlive an edge proxy.
 */
async function answerEvaluation({
  request,
  response,
  guardrail,
  call,
  run,
}: {
  request: Request;
  response: RestProtocolProducer<typeof EVALUATE_MEDIA_TYPES>;
  /** The evaluator a guardrail call runs; absent on a plain evaluate call. */
  guardrail: GuardrailOf | undefined;
  call: PlainJsonCall;
  run: (wait: EvaluationWait) => Promise<LegacyAnswer>;
}): Promise<RestAnswer<"protocol">> {
  if (!acceptsEventStream({ accept: request.headers.get("accept") })) {
    return response.write(await withinPlainJsonWait({ request, call, guardrail, run }));
  }

  return response.events(
    settledEvaluation({
      run: () => run({ signal: request.signal, callerWaiting: () => !request.signal.aborted }),
      traceIds: getOtelSpanContext() ?? {},
    }),
  );
}

/** The request's cut, and whether anyone still reads the answer, as the judge call sees them. */
type EvaluationWait = Readonly<{
  signal: AbortSignal;
  callerWaiting: () => boolean;
  /** Aborts when a guardrail's evaluator has run out of time; absent on any other call. */
  judgeDeadline?: AbortSignal | undefined;
  /** The milliseconds until `judgeDeadline` aborts. */
  judgeTimeLeftMs?: (() => number) | undefined;
}>;

/** Which plain JSON call this is: a resend after its 504 is answered by the judge still running. */
type PlainJsonCall = Readonly<{
  app: EvaluationApi;
  projectId: string;
  evaluatorSlug: string;
  asGuardrail: boolean;
  body: Record<string, unknown>;
  askToReadThread: () => Promise<void>;
}>;

/**
 * The answer, or a 504 once the plain JSON wait is spent; the judge then goes on, and a resend
 * of the same call gets its verdict instead of a second judge.
 * @see modules/evaluation/specs/evaluate-door-failure-modes.feature
 */
async function withinPlainJsonWait({
  request,
  call: { app, askToReadThread, ...call },
  guardrail,
  run,
}: {
  request: Request;
  call: PlainJsonCall;
  guardrail: GuardrailOf | undefined;
  run: (wait: EvaluationWait) => Promise<LegacyAnswer>;
}): Promise<LegacyAnswer> {
  const declared = request.headers.get("content-length");
  try {
    return await app.answerPlainJsonCall({
      ...call,
      bodyBytes: declared === null ? undefined : Number(declared),
      signal: request.signal,
      run,
      // The stored verdict judged this same body: its caller may read the thread it names.
      beforeReplay: () => (call.body.thread_id == null ? Promise.resolve() : askToReadThread()),
      replay: (body) => ({ status: 200, mediaType: PRODUCES_JSON, body }),
    });
  } catch (error) {
    if (!(error instanceof EvaluationResponseTimeoutError)) throw error;
    // A resend whose caller left while it waited is a stopped request, not a timeout.
    if (request.signal.aborted) {
      return stoppedAnswer({ projectId: call.projectId, checkType: call.evaluatorSlug });
    }
    // Every guardrail 504 carries `passed`: the first call's and a resend's alike.
    if (!guardrail) throw error;
    return guardrailTimeoutAnswer({ timedOut: error, guardrail });
  }
}

/** A guardrail answered by its evaluator id, as `{evaluator}` names it in the path. */
type GuardrailOf = Readonly<{ evaluatorType: string }>;

/** The timeout envelope plus `passed`, so a caller reading only `passed` sees no verdict. */
function guardrailTimeoutAnswer({
  timedOut,
  guardrail: { evaluatorType },
}: {
  timedOut: EvaluationResponseTimeoutError;
  guardrail: GuardrailOf;
}): LegacyAnswer {
  const { status, body } = canonicalErrorFor(timedOut, getOtelSpanContext() ?? {});
  const passed = guardrailPassesWhenUnrun({
    evaluatorType,
    kind: "evaluator_timeout",
    cause: "evaluator_timeout",
  });
  logger.warn({ evaluatorType, passed }, "guardrail answered 504 before its judge finished");

  return answer({ ...body, passed }, status);
}

async function* settledEvaluation({
  run,
  traceIds,
}: {
  run: () => Promise<LegacyAnswer>;
  traceIds: { traceId?: string; spanId?: string };
}): AsyncGenerator<RestEvent> {
  const settled = await run().catch((raised: unknown) => failedAnswer({ raised, traceIds }));

  yield { event: "result", data: `{"status":${settled.status},"body":${settled.body}}` };
}

/**
 * The stream is already open, so a failure is written into it rather than as a status: the
 * canonical envelope the JSON path answers, with its `code`, `retryable` and trace ids.
 */
function failedAnswer({
  raised,
  traceIds,
}: {
  raised: unknown;
  traceIds: { traceId?: string; spanId?: string };
}): LegacyAnswer {
  const { status, body } = canonicalErrorFor(raised, traceIds);
  const error = promoteStoreFailure(raised);

  if (!(HandledError.isHandled(error) && error.fault === "customer")) {
    logger.error({ error }, "evaluation failed after its event stream opened");
  }

  return answer(
    { error: legacyErrorOf({ failure: error, code: body.code, status }), ...body },
    status,
  );
}

const GUARDRAIL_NOT_RUN = "LangWatch could not run this guardrail, so it did not pass. Try again.";

/** The evaluator a request settled on: built-in, custom, or a saved workflow. */
type ResolvedEvaluatorDefinition =
  | EvaluatorDefinition<keyof typeof AVAILABLE_EVALUATORS>
  | CustomEvaluatorDefinition;

/** What resolving `{evaluator}` settled, before any body is parsed. */
type ResolvedEvaluator = Readonly<{
  checkType: string;
  settings?: Record<string, unknown> | undefined;
  name?: string | undefined;
  savedEvaluatorId?: string | undefined;
  /** The evaluator a monitor runs, named to the run so a workflow runs its recorded version. */
  monitorEvaluatorId?: string | undefined;
  workflowDefinition?: Readonly<{ name: string; requiredFields: string[] }> | undefined;
  /** The evaluator version the saved evaluator or monitor resolved; null when none. */
  evaluatorVersion?: number | null;
  /** The judge engine whose failing answers decide `passed`; null when it marks none. */
  verdictEngine?: EvaluatorEngine | null | undefined;
}>;

/** One call at an evaluate door, before its evaluator is resolved. */
type EvaluatorCall = Readonly<{
  app: EvaluationApi;
  body: Record<string, unknown>;
  projectId: string;
  evaluatorSlug: string;
  asGuardrail: boolean;
  /** Who the key stands for; null for a legacy key. */
  principal: PrincipalRef | null;
  /** Asks the door whether the key may view traces, right before its thread is read. */
  askToReadThread: () => Promise<void>;
  /** The request's cut (the shutdown drain aborts it) and whether the caller still waits. */
  wait: EvaluationWait;
}>;

/** `failsClosed`: the guardrail passes only content its evaluator judged (ADR-282). */
type SettlingCall = EvaluatorCall & Readonly<{ failsClosed: boolean }>;

/** The call answered as it always was, or as a guardrail that fails closed (ADR-282). */
async function handleEvaluatorCall(call: EvaluatorCall): Promise<LegacyAnswer> {
  const { app, projectId, body, wait } = call;
  const calledAt = performance.now();
  const isGuardrail = call.asGuardrail || Boolean(body.as_guardrail);
  const failsClosed = () => app.guardrailCallsFailClosed({ projectId });
  if (!isGuardrail || !(await flagInTime({ projectId, read: failsClosed }))) {
    return settleEvaluatorCall({ ...call, failsClosed: false });
  }

  return withinGuardrailDeadline({
    projectId,
    wait,
    spentMs: performance.now() - calledAt,
    run: (within) =>
      settleEvaluatorCall({
        ...call,
        body: guardrailBodyOf(body),
        wait: within,
        failsClosed: true,
      }),
  });
}

/** The project's flag, read within its share of the deadline; a read that stalls reads as off. */
async function flagInTime({
  projectId,
  read,
}: {
  projectId: string;
  read: () => Promise<boolean>;
}): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stalled = new Promise<false>((resolve) => {
    timer = setTimeout(() => {
      logger.warn({ projectId }, "the guardrail flag took too long to read; reading off");
      resolve(false);
    }, GUARDRAIL_FLAG_WAIT_MS);
  });

  try {
    return await Promise.race([read(), stalled]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The guardrail's answer by its deadline. The evaluator is stopped a little earlier so its error
 * is recorded; past the deadline the caller is answered whatever is still running.
 */
async function withinGuardrailDeadline({
  projectId,
  wait: { signal, callerWaiting },
  spentMs,
  run,
}: {
  projectId: string;
  wait: EvaluationWait;
  /** What the call already took to learn that it fails closed. */
  spentMs: number;
  run: (wait: EvaluationWait) => Promise<LegacyAnswer>;
}): Promise<LegacyAnswer> {
  const judge = new AbortController();
  const judgeMs = GUARDRAIL_JUDGE_DEADLINE_MS - spentMs;
  const judgeEndsAt = nowEpochMs() + judgeMs;
  const judgeTimer = setTimeout(() => judge.abort(), judgeMs);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const spent = new Promise<typeof STOPPED_WAITING>((resolve) => {
    timer = setTimeout(() => resolve(STOPPED_WAITING), GUARDRAIL_DEADLINE_MS - spentMs);
  });
  const running = run({
    signal,
    callerWaiting: () => callerWaiting() && !judge.signal.aborted,
    judgeDeadline: judge.signal,
    judgeTimeLeftMs: () => wholeTimerMs(judgeEndsAt - nowEpochMs()),
  }).then(failedClosedAnswer, (error: unknown) =>
    failedClosedOnError({ error, signal, projectId }),
  );

  try {
    const settled = await Promise.race([running, spent]);
    if (settled !== STOPPED_WAITING) return settled;
  } finally {
    clearTimeout(judgeTimer);
    clearTimeout(timer);
  }

  logger.warn({ projectId }, "guardrail answered at its deadline before its evaluator settled");

  return answer(
    guardrailNotJudgedBody({
      code: "evaluator_timeout",
      kind: "evaluator_timeout",
      details: GUARDRAIL_TIMED_OUT,
    }),
    200,
  );
}

/** A refusal as the guardrail's own answer: older SDKs read any HTTP failure as a pass. */
function failedClosedAnswer(settled: LegacyAnswer): LegacyAnswer {
  if (settled.status === 200) return settled;
  const body = evaluateErrorSchema.parse(JSON.parse(settled.body));
  if (Number(settled.status) === 499) return answer({ ...body, passed: false }, 499);

  return answer(
    guardrailNotJudgedBody({
      code: body.kind ?? (settled.status === 404 ? "evaluator_not_found" : "validation_error"),
      details: body.error,
      meta: body.meta,
    }),
    200,
  );
}

/** A refusal the caller can act on, as a guardrail that did not pass. */
function refusedGuardrailAnswer({ code, message, meta }: HandledError): LegacyAnswer {
  return answer(guardrailNotJudgedBody({ code, details: message, meta }), 200);
}

/** A call that threw before a verdict: named when the caller can act on it, else logged. */
function failedClosedOnError({
  error,
  signal,
  projectId,
}: {
  error: unknown;
  signal: AbortSignal;
  projectId: string;
}): LegacyAnswer {
  if (stoppedByCut({ signal, error })) {
    return failedClosedAnswer(stoppedAnswer({ projectId, checkType: "guardrail" }));
  }
  if (HandledError.isHandled(error) && error.fault === "customer") {
    return refusedGuardrailAnswer(error);
  }
  logger.error(
    { err: withholdWhere({ error, holds: holdsKeyText }), projectId },
    "guardrail failed before its verdict",
  );

  return answer(
    guardrailNotJudgedBody({ code: "evaluator_execution_error", details: GUARDRAIL_NOT_RUN }),
    200,
  );
}

async function settleEvaluatorCall(call: SettlingCall): Promise<LegacyAnswer> {
  const { app, body, projectId, evaluatorSlug, asGuardrail, wait, failsClosed } = call;
  const saved = evaluatorSlug.startsWith("evaluators/")
    ? await resolveSavedEvaluator(app, projectId, evaluatorSlug)
    : await resolveMonitorEvaluator(app, projectId, evaluatorSlug);

  if ("refusal" in saved) return saved.refusal;

  const monitor = evaluatorSlug.startsWith("evaluators/")
    ? null
    : await app.findMonitorBySlug({ projectId, slug: evaluatorSlug });

  const switchedOff = await buildDisabledGuardrailAnswer({
    app,
    projectId,
    saved,
    monitor,
    isGuardrail: failsClosed,
  });
  if (switchedOff) return switchedOff;

  const readable = await refuseStoredResultsEngine({
    app,
    projectId,
    saved,
    monitor,
    isGuardrail: asGuardrail || Boolean(body.as_guardrail),
    failsClosed,
  });
  if (readable.kind === "refused") return readable.answer;

  // Every legacy `langevals/pairwise_compare` dispatch — from a saved
  // evaluator, a monitor, or a bare slug — is transparently rerouted to
  // select_best_compare here.
  const isLegacyPairwiseDispatch = saved.checkType === LEGACY_PAIRWISE_EVALUATOR_TYPE;
  const checkType = resolveDispatchEvaluatorType(saved.checkType) ?? saved.checkType;

  const definition = saved.workflowDefinition
    ? { evaluatorDefinition: saved.workflowDefinition }
    : await resolveEvaluatorDefinition({ app, projectId, checkType });
  if ("refusal" in definition) return definition.refusal;
  const { evaluatorDefinition } = definition;

  let params: EvaluationRESTParams;

  try {
    params = evaluationInputSchema.parse({ ...body, thread_id: undefined });
  } catch (error) {
    logInvalid({ error, projectId, message: "invalid evaluation params received" });

    return answer({ error: sentenceFor(error) }, 400);
  }

  const isGuardrail = !!(asGuardrail || params.as_guardrail);
  const disabled = await buildDisabledGuardrailAnswer({
    app,
    projectId,
    saved,
    monitor,
    isGuardrail,
  });

  if (disabled) return disabled;

  applySettingsTraceId({ params, body });

  const merged = await mergeEvaluatorSettings({
    app,
    projectId,
    checkType,
    params,
    saved,
    monitor,
    isLegacyPairwiseDispatch,
    evaluatorDefinition,
  });

  if ("refusal" in merged) return merged.refusal;

  const settings = merged.settings ?? {};
  const read = await readEvaluatorData({
    call,
    checkType,
    evaluatorName: saved.name,
    evaluatorDefinition,
    settings,
    sent: isLegacyPairwiseDispatch ? translateLegacyPairwisePayload(params.data) : params.data,
  });

  if ("refusal" in read) return read.refusal;

  return runAndReport({
    app,
    projectId,
    checkType,
    data: read.data,
    settings,
    isDefaultModel: merged.isDefaultModel,
    params,
    saved,
    monitor,
    isGuardrail,
    failsClosed,
    wait,
  });
}

/**
 * An evaluation that reads stored traces, refused by name where the editor's rules apply. A
 * guardrail's refusal is its own answer, whether or not it blocks what was not judged.
 */
async function refuseStoredResultsEngine({
  app,
  projectId,
  saved,
  monitor,
  isGuardrail,
  failsClosed,
}: {
  app: EvaluationApi;
  projectId: string;
  saved: ResolvedEvaluator;
  monitor: EvaluationMonitorSummary | null;
  isGuardrail: boolean;
  failsClosed: boolean;
}): Promise<{ kind: "readable" } | { kind: "refused"; answer: LegacyAnswer }> {
  const { checkType } = saved;
  const engine = deriveStoredResultsEngine({ checkType, level: monitor?.level });
  if (engine === null) return { kind: "readable" };
  const refuses = () => app.refusesStoredResults({ projectId });
  if (!failsClosed && !(await flagInTime({ projectId, read: refuses }))) {
    return { kind: "readable" };
  }

  const error = new EngineNotRealtimeError({ engine });
  if (!isGuardrail) throw error;
  const disabled = await buildDisabledGuardrailAnswer({
    app,
    projectId,
    saved,
    monitor,
    isGuardrail,
  });

  return { kind: "refused", answer: disabled ?? refusedGuardrailAnswer(error) };
}

/** What the evaluator is handed, or the refusal of a call that leaves out what it reads. */
async function readEvaluatorData({
  call,
  checkType,
  evaluatorName,
  evaluatorDefinition,
  settings,
  sent: fields,
}: {
  call: SettlingCall;
  checkType: string;
  /** The name a member gave it; none for a built-in evaluator called by its id. */
  evaluatorName: string | undefined;
  evaluatorDefinition: ResolvedEvaluatorDefinition;
  settings: Record<string, unknown>;
  sent: Record<string, unknown>;
}): Promise<{ data: EvaluationDispatchData } | { refusal: LegacyAnswer }> {
  const { projectId, failsClosed } = call;
  const { name, requiredFields } = evaluatorDefinition;
  const thread = failsClosed
    ? await withThreadConversation({ call, checkType, settings, requiredFields, sent: fields })
    : { sent: fields };
  if ("refusal" in thread) return thread;
  const { sent } = thread;
  const [missed] = failsClosed
    ? findMissingGuardrailVariables({ checkType, sent, requiredFields, settings })
    : [];
  if (missed) {
    const error = new EvaluatorMissingFieldError(missed, evaluatorName ?? name);
    return { refusal: missingFieldAnswer({ error, projectId }) };
  }

  try {
    const data = failsClosed
      ? guardrailDataOf({ checkType, sent, settings })
      : getEvaluatorDataForParams(checkType, sent);
    const missing = detectMissingRequiredField({ evaluatorDefinition, data, projectId });

    return missing ? { refusal: missing } : { data };
  } catch (error) {
    logInvalid({ error, projectId, message: "invalid evaluation data received" });

    return { refusal: answer({ error: sentenceFor(error) }, 400) };
  }
}

/** The fields the call sent, with its thread's stored conversation when the evaluator reads one. */
async function withThreadConversation({
  call: { app, projectId, principal, askToReadThread, body },
  checkType,
  settings,
  requiredFields,
  sent,
}: {
  call: SettlingCall;
  checkType: string;
  settings: Record<string, unknown>;
  requiredFields: readonly string[];
  sent: Record<string, unknown>;
}): Promise<{ sent: Record<string, unknown> } | { refusal: LegacyAnswer }> {
  const threadId = body.thread_id ?? undefined;
  if (threadId === undefined) return { sent };
  if (typeof threadId !== "string" || !threadId.trim()) {
    throw new ValidationError("thread_id must be a conversation id, as text");
  }
  if (!readsStoredConversation({ checkType, sent, requiredFields })) return { sent };
  await askToReadThread();
  const conversation = await app.readGuardrailConversation({
    projectId,
    threadId,
    settings,
    principal,
    reads: conversationFormOf(checkType),
  });
  if (conversation.kind === "hidden") {
    const refusal = guardrailNotJudgedBody({
      code: "evaluator_skipped",
      details: GUARDRAIL_CONTENT_HIDDEN,
    });

    return { refusal: answer(refusal, 200) };
  }

  return { sent: withStoredConversation({ checkType, sent, conversation }) };
}

/**
 * A guardrail that is switched off does not block the request it was guarding: it skips, and says
 * it passed. PII detection is also asked for by its evaluator, which the copied code names.
 */
async function buildDisabledGuardrailAnswer({
  app,
  projectId,
  saved,
  monitor,
  isGuardrail,
}: {
  app: EvaluationApi;
  projectId: string;
  saved: ResolvedEvaluator;
  monitor: EvaluationMonitorSummary | null;
  isGuardrail: boolean;
}): Promise<LegacyAnswer | null> {
  if (!isGuardrail || monitor?.enabled) return null;
  const evaluatorId = saved.savedEvaluatorId;
  const isOff =
    monitor !== null ||
    (evaluatorId !== undefined &&
      saved.checkType === PII_DETECTION_EVALUATOR &&
      (await app.isPiiGuardrailSwitchedOff({ projectId, evaluatorId })));
  if (!isOff) return null;

  return answer({ status: "skipped", details: `Guardrail is not enabled`, passed: true }, 200);
}

/** The `evaluators/{slug|id}` form, and the three refusals it can answer. */
async function resolveSavedEvaluator(
  app: EvaluationApi,
  projectId: string,
  evaluatorSlug: string,
): Promise<ResolvedEvaluator | { refusal: LegacyAnswer }> {
  const slugOrId = evaluatorSlug.replace("evaluators/", "");

  try {
    const resolved = await app.resolveSavedEvaluator({ idOrSlug: slugOrId, projectId });

    return {
      checkType: resolved.checkType,
      settings: resolved.settings,
      name: resolved.name,
      savedEvaluatorId: resolved.evaluatorId,
      workflowDefinition: resolved.requiredFields
        ? { name: resolved.name, requiredFields: resolved.requiredFields }
        : void 0,
      evaluatorVersion: resolved.evaluatorVersion,
      verdictEngine: resolved.verdictEngine ?? null,
    };
  } catch (error) {
    if (error instanceof EvaluatorNotFoundError) {
      return {
        refusal: answer({ error: `Evaluator not found with slug or id: ${slugOrId}` }, 404),
      };
    }

    if (error instanceof EvaluatorWorkflowNotFoundError) {
      return { refusal: answer({ error: error.message }, 404) };
    }

    if (error instanceof EvaluatorInvalidConfigError) {
      return { refusal: answer({ error: error.message }, 400) };
    }

    throw error;
  }
}

/** A monitor slug, or the bare evaluator id the slug was not. */
async function resolveMonitorEvaluator(
  app: EvaluationApi,
  projectId: string,
  evaluatorSlug: string,
): Promise<ResolvedEvaluator> {
  const monitor = await app.findMonitorBySlug({ projectId, slug: evaluatorSlug });

  if (!monitor) return { checkType: evaluatorSlug };

  return {
    checkType: monitor.checkType,
    settings: monitor.parameters as Record<string, unknown> | undefined,
    name: monitor.name,
    ...(monitor.evaluatorId ? { monitorEvaluatorId: monitor.evaluatorId } : {}),
    workflowDefinition: await monitorWorkflowFields({ app, projectId, monitor }),
    evaluatorVersion: monitor.evaluatorVersion,
    verdictEngine: monitor.verdictEngine ?? null,
  };
}

/** A workflow monitor's required fields, read at the evaluator version it runs. */
async function monitorWorkflowFields({
  app,
  projectId,
  monitor,
}: {
  app: EvaluationApi;
  projectId: string;
  monitor: EvaluationMonitorSummary;
}): Promise<ResolvedEvaluator["workflowDefinition"]> {
  if (!monitor.evaluatorId || !monitor.checkType.startsWith("custom/")) return undefined;
  const version = monitor.evaluatorVersion === null ? "" : `:${monitor.evaluatorVersion}`;
  try {
    const resolved = await app.resolveSavedEvaluator({
      idOrSlug: `${monitor.evaluatorId}${version}`,
      projectId,
    });
    return resolved.requiredFields
      ? { name: monitor.name, requiredFields: resolved.requiredFields }
      : undefined;
  } catch (error) {
    if (error instanceof HandledError) return undefined;
    throw error;
  }
}

/**
 * The evaluator's own defaults, then the saved or monitor settings, then the
 * per-call overrides, parsed by the evaluator's settings schema.
 */
async function mergeEvaluatorSettings({
  app,
  projectId,
  checkType,
  params,
  saved,
  monitor,
  isLegacyPairwiseDispatch,
  evaluatorDefinition,
}: {
  app: EvaluationApi;
  projectId: string;
  checkType: string;
  params: EvaluationRESTParams;
  saved: ResolvedEvaluator;
  monitor: EvaluationMonitorSummary | null;
  isLegacyPairwiseDispatch: boolean;
  evaluatorDefinition: ResolvedEvaluatorDefinition;
}): Promise<
  | { settings: Record<string, unknown> | undefined; isDefaultModel: boolean }
  | { refusal: LegacyAnswer }
> {
  const settingsSchema = evaluatorSettingsSchemaFor(checkType);
  const stored = saved.settings ?? monitor?.parameters ?? {};

  try {
    // Translated as one with the call's own settings, so a prompt sent in the
    // request body is read by the same rule as a saved one.
    const asked = callSettingsOver({
      checkType,
      saved: stored as Record<string, unknown>,
      call: params.settings ?? undefined,
    });
    const finalSettings = {
      // Custom evaluator definitions have no `settings` to derive defaults
      // from — getEvaluatorDefaultSettings returns {} for that arm instead of
      // crashing. (Workflow evaluators never reach it: this branch.)
      ...(!saved.workflowDefinition
        ? getEvaluatorDefaultSettings(
            evaluatorDefinition,
            await resolveEvaluatorSettingsDefaults(app, projectId),
            { defaultModel: DEFAULT_MODEL, embeddingsModel: DEFAULT_EMBEDDINGS_MODEL },
          )
        : {}),
      ...(isLegacyPairwiseDispatch ? translateLegacyPairwiseSettings(asked) : asked),
    };

    // The generated schema declares only the evaluator's own fields, so the model editor's
    // generation parameters are put back after the parse, as a scenario run forwards them.
    return {
      settings: parseDispatchSettings({
        checkType,
        given: asked,
        schema: settingsSchema.found ? settingsSchema.schema : undefined,
        settings: withSavedPiiSwitchesRead({ checkType, settings: finalSettings }),
      }),
      isDefaultModel: isLlmJudgeEvaluator(checkType) && !asked.model,
    };
  } catch (error) {
    logInvalid({ error, projectId, message: "invalid settings received for the evaluator" });

    return {
      refusal: answer(
        { error: `Invalid settings for ${checkType} evaluator: ${sentenceFor(error)}` },
        400,
      ),
    };
  }
}

/** The first required field this input does not carry, as its own refusal. */
function detectMissingRequiredField({
  evaluatorDefinition,
  data,
  projectId,
}: {
  evaluatorDefinition: ResolvedEvaluatorDefinition;
  data: EvaluationDispatchData;
  projectId: string;
}): LegacyAnswer | null {
  for (const requiredField of evaluatorDefinition.requiredFields) {
    if (data.data[requiredField] !== undefined && data.data[requiredField] !== null) continue;

    const error = new EvaluatorMissingFieldError(requiredField, evaluatorDefinition.name);
    return missingFieldAnswer({ error, projectId });
  }

  return null;
}

/** `error` is this door's long-standing sentence; `kind` carries the HandledError `code`. */
function missingFieldAnswer({
  error: { code, meta, message, httpStatus },
  projectId,
}: {
  error: EvaluatorMissingFieldError;
  projectId: string;
}): LegacyAnswer {
  logger.warn({ code, meta, projectId }, "missing required field for evaluator");

  return answer({ error: message, kind: code, meta }, httpStatus);
}

/** A run that threw, as the result the caller reads, logged at the level of whose fault it is. */
function failedRunResult({
  error,
  projectId,
  evaluatorId,
  evaluatorType,
  engine,
}: {
  error: unknown;
  projectId: string;
  evaluatorId: string;
  evaluatorType: string;
  engine: EvaluatorEngine | null;
}): CausedEvaluationResult {
  const result = {
    ...internalErrorResult(detailOf(error)),
    reason: deriveThrownFailureCause({ error, engine, evaluatorType }),
  };
  const { kind } = evaluatorResultFailureOf(result);
  const err = withholdWhere({ error, holds: holdsKeyText });
  // A provider refusing the project's own key or limits is the project's to fix, not ours;
  // our own evaluator runtime failing is ours, whatever its message reads like.
  const ours = error instanceof HandledError && error.fault === "platform";
  const failure = evaluatorFailureLogFieldsOf({
    error,
    projectId,
    evaluatorId,
    evaluatorType,
    engine,
  });
  if (kind === "evaluator_error" || ours)
    logger.error({ ...failure, err, kind }, "error running evaluation");
  else logger.warn({ ...failure, err, kind }, "evaluator could not run");
  return result;
}

/** The id a run files under: a guardrail's is the monitor's, an evaluate call's the caller's. */
function reportedEvaluatorIdOf({
  saved,
  isGuardrail,
  monitor,
  params,
  checkType,
}: {
  saved: ResolvedEvaluator;
  isGuardrail: boolean;
  monitor: EvaluationMonitorSummary | null;
  params: EvaluationRESTParams;
  checkType: string;
}): string {
  return (
    saved.savedEvaluatorId ??
    (isGuardrail ? monitor?.id : undefined) ??
    params.evaluator_id ??
    deriveEvaluatorId({ name: params.name ?? monitor?.name ?? checkType })
  );
}

/** What a run is told of the saved evaluator behind it. */
function savedRunOf(saved: ResolvedEvaluator) {
  const evaluatorId = saved.savedEvaluatorId ?? saved.monitorEvaluatorId;
  const evaluatorVersion = saved.evaluatorVersion ?? null;
  return {
    ...(evaluatorId ? { evaluatorId } : {}),
    ...(evaluatorVersion === null ? {} : { evaluatorVersion }),
    verdictEngine: saved.verdictEngine ?? null,
  };
}

/** The run, its cost, the verdict it reports, and the body the caller reads. */
async function runAndReport({
  app,
  projectId,
  checkType,
  data,
  settings,
  isDefaultModel,
  params,
  saved,
  monitor,
  isGuardrail,
  failsClosed,
  wait,
}: {
  app: EvaluationApi;
  projectId: string;
  checkType: string;
  data: EvaluationDispatchData;
  settings: Record<string, unknown>;
  /** Neither the saved evaluator nor the call names the model in the settings. */
  isDefaultModel: boolean;
  params: EvaluationRESTParams;
  saved: ResolvedEvaluator;
  monitor: EvaluationMonitorSummary | null;
  isGuardrail: boolean;
  /** Whether the guardrail answers a pass only for content its evaluator judged (ADR-282). */
  failsClosed: boolean;
  wait: EvaluationWait;
}): Promise<LegacyAnswer> {
  const { signal, judgeDeadline, judgeTimeLeftMs } = wait;
  const evaluationId = params.evaluation_id ?? generate(EVALUATION_KSUID_PREFIX).toString();
  const evaluatorId = reportedEvaluatorIdOf({ saved, isGuardrail, monitor, params, checkType });
  const evaluatorName = saved.name;
  const evaluatorVersion = saved.evaluatorVersion ?? null;

  const runWith = (runSignal: AbortSignal) =>
    app.runEvaluator({
      projectId,
      evaluatorType: checkType,
      data,
      settings,
      ...(isDefaultModel ? { isDefaultModel } : {}),
      ...savedRunOf(saved),
      ...(isGuardrail ? { isGuardrail: true } : {}),
      ...(isGuardrail && monitor
        ? { onlineEvaluation: { id: monitor.id, name: monitor.name } }
        : {}),
      signal: runSignal,
      answerWithinMs: judgeTimeLeftMs?.(),
    });
  const runEval = () => untilJudgeDeadline({ signal, judgeDeadline, run: runWith });

  const ran = await settledRun({
    runEval,
    evaluatorType: checkType,
    wait,
    failed: (error) => ({
      ...failedRunResult({
        error,
        projectId,
        evaluatorId,
        evaluatorType: checkType,
        engine: saved.verdictEngine ?? null,
      }),
      ...paidBeforeFailureOf(error),
    }),
  });
  if (ran === STOPPED) return stoppedAnswer({ projectId, checkType });
  if ("refused" in ran) return missingFieldAnswer({ error: ran.refused, projectId });

  const costing = withRecordedCost({
    app,
    projectId,
    result: ran,
    costType: isGuardrail ? "GUARDRAIL" : "TRACE_CHECK",
    costName: evaluatorName ?? monitor?.name ?? checkType,
    referenceId: evaluatorName ?? monitor?.id ?? checkType,
    traceId: params.trace_id,
  });
  let result = await resultBesideCost({ ran, costing, failsClosed });

  // Its peers may be closed by now; recording no verdict keeps the evaluation retryable.
  if (result.status === "error" && signal.aborted) return stoppedAnswer({ projectId, checkType });

  result = withRedactedError(result);

  const report = async () =>
    reportVerdict({
      app,
      projectId,
      evaluationId,
      evaluatorId,
      evaluatorName: evaluatorName ?? monitor?.name ?? params.name ?? undefined,
      evaluatorVersion,
      checkType,
      params,
      isGuardrail,
      result,
      ...(await costInTime({ costing, projectId })),
    });

  const { callerWaiting } = wait;
  await (failsClosed
    ? recordedBehindVerdict({ report, projectId })
    : published({ report, callerWaiting }));

  const isUnjudged = isGuardrail && !failsClosed && result.status !== "processed";
  const passesAs = isUnjudged
    ? await unjudgedTypeOf({ app, projectId, checkType, settings, saved })
    : checkType;

  return verdictAnswer({ result, isGuardrail, failsClosed, checkType: passesAs });
}

/** Whose rule a guardrail without a verdict follows: its old id's for a check the upgrade moved. */
async function unjudgedTypeOf({
  app,
  projectId,
  checkType: evaluatorType,
  settings,
  saved,
}: {
  app: EvaluationApi;
  projectId: string;
  checkType: string;
  settings: Record<string, unknown>;
  saved: ResolvedEvaluator;
}): Promise<string> {
  const { evaluatorId, evaluatorVersion } = savedRunOf(saved);
  if (!evaluatorId || !isLlmJudgeEvaluator(evaluatorType)) return evaluatorType;
  const asked = { projectId, evaluatorType, settings, evaluatorId, evaluatorVersion };
  return app.getGuardrailEvaluatorType(asked);
}

/** The run's result for the caller; a guardrail without a verdict does not pass (ADR-282). */
function verdictAnswer({
  result,
  isGuardrail,
  failsClosed,
  checkType,
}: {
  result: SingleEvaluationResult;
  isGuardrail: boolean;
  failsClosed: boolean;
  checkType: string;
}): LegacyAnswer {
  if (failsClosed && hasNoVerdict(result)) {
    return answer(
      guardrailNotJudgedBody({ code: "evaluator_no_verdict", details: GUARDRAIL_NO_VERDICT }),
      200,
    );
  }

  return answer(publishedResult({ result, isGuardrail, failsClosed, checkType }), 200);
}

/** The evaluator's result; a guardrail's is a timeout once its deadline passes, even mid-run. */
async function untilJudgeDeadline({
  signal,
  judgeDeadline,
  run,
}: {
  signal: AbortSignal;
  judgeDeadline: AbortSignal | undefined;
  run: (signal: AbortSignal) => Promise<SingleEvaluationResult>;
}): Promise<SingleEvaluationResult> {
  if (!judgeDeadline) return run(signal);
  if (judgeDeadline.aborted) return guardrailTimeoutResult();
  let onDeadline: (() => void) | undefined;
  const expired = new Promise<SingleEvaluationResult>((resolve) => {
    onDeadline = () => resolve(guardrailTimeoutResult());
    judgeDeadline.addEventListener("abort", onDeadline, { once: true });
  });
  const judged = run(AbortSignal.any([signal, judgeDeadline])).catch((error: unknown) => {
    if (judgeDeadline.aborted && !signal.aborted) return guardrailTimeoutResult();
    throw error;
  });

  try {
    return await Promise.race([judged, expired]);
  } finally {
    if (onDeadline) judgeDeadline.removeEventListener("abort", onDeadline);
  }
}

/** A guardrail's verdict waits briefly for its cost and record, which then go on behind it. */
async function recordedBehindVerdict({
  report,
  projectId,
}: {
  report: () => Promise<void>;
  projectId: string;
}): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const recorded = published({ report, callerWaiting: () => false }).catch((error: unknown) =>
    logger.error({ err: error, projectId }, "guardrail verdict answered but not recorded"),
  );
  const waited = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, GUARDRAIL_RECORD_WAIT_MS);
  });
  await Promise.race([recorded, waited]);
  clearTimeout(timer);
}

const STOPPED = Symbol("the request ended before the run finished");

/**
 * The verdict published. A failure while the caller waits is theirs to resend (a retryable 503);
 * one after they stopped waiting is published again with the same verdict and cost, never
 * re-judged.
 */
async function published({
  report,
  callerWaiting,
}: {
  report: () => Promise<void>;
  callerWaiting: () => boolean;
}): Promise<void> {
  try {
    return await report();
  } catch (error) {
    if (callerWaiting()) throw error;
  }

  for (const [attempt, delayMs] of LATE_REPORT_RETRY_DELAYS_MS.entries()) {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    try {
      return await report();
    } catch (error) {
      if (attempt === LATE_REPORT_RETRY_DELAYS_MS.length - 1) throw error;
    }
  }
}

/**
 * The run, retried once on a timeout while the caller still waits (a retry nobody reads is a
 * second paid judge call), or STOPPED when the request was cut under it. An exact check is not
 * retried: the same rule on the same texts takes as long again (ADR-287).
 */
async function settledRun({
  runEval,
  evaluatorType,
  wait: { signal, callerWaiting },
  failed,
}: {
  runEval: () => Promise<SingleEvaluationResult>;
  evaluatorType: string;
  wait: EvaluationWait;
  failed: (error: unknown) => SingleEvaluationResult;
}): Promise<SingleEvaluationResult | typeof STOPPED | { refused: EvaluatorMissingFieldError }> {
  try {
    const first = await runEval();

    const isRetried =
      timedOut(first) &&
      !hasSpentItsTries(first) &&
      !exactCheckTimedOut({ evaluatorType, result: first });
    return isRetried && !signal.aborted && callerWaiting() ? await runEval() : first;
  } catch (error) {
    if (error instanceof EvaluatorMissingFieldError) return { refused: error };
    return stoppedByCut({ signal, error }) ? STOPPED : failed(error);
  }
}

/** The result with its cost recorded, or an internal error when the cost could not be. */
async function withRecordedCost({
  app,
  projectId,
  result,
  costType,
  costName,
  referenceId,
  traceId,
}: {
  app: EvaluationApi;
  projectId: string;
  result: SingleEvaluationResult;
  costType: "GUARDRAIL" | "TRACE_CHECK";
  costName: string;
  referenceId: string;
  traceId: string | null | undefined;
}): Promise<{ result: SingleEvaluationResult; costId: string | undefined }> {
  if (!("cost" in result && result.cost)) return { result, costId: undefined };

  try {
    const cost = await app.recordEvaluationCost({
      id: generate(COST_KSUID_PREFIX).toString(),
      projectId,
      costType,
      costName,
      referenceType: "CHECK",
      referenceId,
      amount: result.cost.amount,
      currency: result.cost.currency,
      extraInfo: { trace_id: traceId },
    });

    return { result, costId: cost.id };
  } catch (error) {
    // Ours, not the provider's: the caller gets no provider hint and the log keeps the cause.
    logger.error({ err: error, projectId }, "error recording the evaluation cost");

    return { result: internalErrorResult(COST_NOT_RECORDED), costId: undefined };
  }
}

/**
 * A guardrail that fails closed keeps its verdict and does not wait for its cost; others do. A
 * timeout is kept too: a cost that could not be recorded must not turn it into a pass.
 */
async function resultBesideCost({
  ran,
  costing,
  failsClosed,
}: {
  ran: SingleEvaluationResult;
  costing: Promise<{ result: SingleEvaluationResult }>;
  failsClosed: boolean;
}): Promise<SingleEvaluationResult> {
  return failsClosed || timedOut(ran) ? ran : (await costing).result;
}

/** The cost's id once it is written; a write that does not settle must not lose the verdict. */
async function costInTime({
  costing,
  projectId,
}: {
  costing: Promise<{ costId: string | undefined }>;
  projectId: string;
}): Promise<{ costId: string | undefined }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stalled = new Promise<{ costId: undefined }>((resolve) => {
    timer = setTimeout(() => {
      logger.warn({ projectId }, "the evaluation cost took too long; recording without it");
      resolve({ costId: undefined });
    }, GUARDRAIL_COST_WAIT_MS);
  });

  try {
    const { costId } = await Promise.race([costing, stalled]);

    return { costId };
  } finally {
    clearTimeout(timer);
  }
}

/** The verdict, on the pipeline every other evaluation travels on. */
async function reportVerdict({
  app,
  projectId,
  evaluationId,
  evaluatorId,
  evaluatorName,
  evaluatorVersion,
  checkType,
  params,
  isGuardrail,
  result,
  costId,
}: {
  app: EvaluationApi;
  projectId: string;
  evaluationId: string;
  evaluatorId: string;
  evaluatorName: string | undefined;
  evaluatorVersion: number | null;
  checkType: string;
  params: EvaluationRESTParams;
  isGuardrail: boolean;
  result: SingleEvaluationResult;
  costId: string | undefined;
}): Promise<void> {
  const details = "details" in result ? result.details : undefined;

  try {
    await app.reportEvaluation({
      tenantId: projectId,
      evaluationId,
      evaluatorId,
      evaluatorType: checkType,
      evaluatorName,
      traceId: params.trace_id ?? undefined,
      isGuardrail,
      // A call to this route is never an online run, whichever id it is filed under (ADR-245).
      origin: "evaluate",
      status: result.status,
      // The custom-evaluator error path spreads the raw evaluator result
      // (`{ ...result, status: "error" }`), so `"score" in result` is NOT
      // protective here — gate on status instead (#6833).
      ...verdictOf(result),
      details,
      costId: costId ?? null,
      evaluatorVersion,
      occurredAt: nowInstant().epochMilliseconds,
      error: result.status === "error" ? evaluatorResultErrorTextOf(result) : undefined,
      ...(result.status === "processed" ? {} : resultReasonFieldOf(result)),
    });
  } catch (eventError) {
    logger.error(
      { err: eventError, projectId, evaluationId },
      "Failed to emit evaluation reported event",
    );
    // A 200 here would lose the verdict for good; a retryable 503 lets the caller send it again.
    throw new EvaluationReportUnavailableError();
  }
}

/** The verdict fields a completed run is allowed to publish. */
function verdictOf(
  result: SingleEvaluationResult,
): Readonly<{ score?: number; passed?: boolean; label?: string }> {
  if (result.status !== "processed") return {};

  return {
    score: typeof result.score === "number" ? result.score : undefined,
    passed: result.passed ?? undefined,
    label: result.label ?? undefined,
  };
}

/** Why a run was skipped; a call that fails closed always gets a code and a reason. */
function skipReasonOf({
  result,
  failsClosed,
}: {
  result: Extract<SingleEvaluationResult, { status: "skipped" }>;
  failsClosed: boolean;
}): { details?: string | null; code?: string } {
  const details = result.details ? redactSecretFragments(result.details) : result.details;
  if (!failsClosed) return { details };

  return {
    code: resultReasonFieldOf(result).reason ?? "evaluator_skipped",
    details: details || GUARDRAIL_SKIPPED,
  };
}

/** The result as the caller reads it: no traceback, and a guardrail verdict. */
function publishedResult({
  result,
  isGuardrail,
  failsClosed,
  checkType,
}: {
  result: SingleEvaluationResult;
  isGuardrail: boolean;
  failsClosed: boolean;
  checkType: string;
}): EvaluationRESTResult {
  if (result.status === "error") {
    const { cause, kind, hint, message } = evaluatorResultFailureOf(result);
    const passesUnrun = guardrailPassesWhenUnrun({ evaluatorType: checkType, kind, cause });

    return {
      status: "error",
      error_type: "EVALUATOR_ERROR",
      kind,
      ...(failsClosed ? { code: kind } : {}),
      hint,
      details: message,
      ...(isGuardrail ? { passed: !failsClosed && passesUnrun } : {}),
    };
  }

  if (result.status === "skipped") {
    const { details } = result;
    const passed = guardrailPassesWhenSkipped({ evaluatorType: checkType, details, failsClosed });
    return {
      status: "skipped",
      ...skipReasonOf({ result, failsClosed: failsClosed && !passed }),
      // An evaluation that declines to score can still have spent money: the
      // comparison judge pays for both of its passes before finding they
      // disagree. Only the fields named here leave the boundary.
      ...(result.cost ? { cost: result.cost } : {}),
      ...(isGuardrail ? { passed } : {}),
    };
  }

  return { ...result, ...(isGuardrail ? { passed: result.passed ?? true } : {}) };
}

async function resolveEvaluatorDefinition({
  app,
  projectId,
  checkType,
}: {
  app: EvaluationApi;
  projectId: string;
  checkType: string;
}): Promise<{ evaluatorDefinition: EvaluatorIncludingCustom } | { refusal: LegacyAnswer }> {
  try {
    return {
      evaluatorDefinition: getEvaluatorIncludingCustom({
        checkType: checkType as EvaluatorTypes,
        customEvaluators: getWorkflowsRequiredFields({
          workflows: await app.listCustomEvaluators({ projectId }),
        }),
      }),
    };
  } catch (error) {
    if (error instanceof HandledError && error.code === "evaluator_not_found") {
      return { refusal: answer({ error: `Evaluator not found: ${checkType}` }, 404) };
    }
    throw error;
  }
}

// ============ Shared helpers ============

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** A `settings.trace_id` in the raw body names the trace the evaluation is attributed to. */
function applySettingsTraceId({
  params,
  body,
}: {
  params: EvaluationRESTParams;
  body: Record<string, unknown>;
}): void {
  const traceId = isJsonObject(body.settings) ? body.settings.trace_id : undefined;
  if (typeof traceId === "string" && traceId) params.trace_id = traceId;
}

/** A refusal's sentence, whichever kind of failure produced it. */
function sentenceFor(error: unknown): string {
  if (error instanceof ZodErrorClass) return fromZodError(error).message;
  if (error instanceof Error) return error.message;

  return String(error);
}

/** One rejected input; the logger states the schema's issues by their paths and rules. */
function logInvalid({
  error,
  projectId,
  message,
}: {
  error: unknown;
  projectId: string;
  message: string;
}): void {
  logger.warn({ err: error, projectId }, message);
}

/** A run that failed because its request was cut, or because the process closed under it. */
function stoppedByCut({ signal, error }: { signal: AbortSignal; error: unknown }): boolean {
  return (
    signal.aborted || (error instanceof FeatureApiUnavailableError && error.phase === "closed")
  );
}

/** A cut run: one warning, and a retryable 4xx so the request log does not page anyone. */
function stoppedAnswer({
  projectId,
  checkType,
}: {
  projectId: string;
  checkType: string;
}): LegacyAnswer {
  logger.warn({ projectId, checkType }, "evaluation stopped: its request ended before it finished");

  return answer(
    {
      error: "The evaluation stopped before it finished. Send it again.",
      kind: EVALUATION_REQUEST_ABORTED,
      retryable: true,
    },
    499,
  );
}

/** An evaluator that ran out of time is retried exactly once. */
function timedOut(result: SingleEvaluationResult): boolean {
  if (result.status !== "error") return false;

  const cause = deriveEvaluatorResultCause(result);
  if (cause) return cause === "evaluator_timeout";
  return (result.details ?? "").toLowerCase().includes("timed out");
}

/** The judge already asked a second model within its limit, so another run doubles the wait. */
function hasSpentItsTries(result: SingleEvaluationResult): boolean {
  return result.status === "error" && result.error_type === "classifier_timed_out";
}

/** An error or skip with no key text, so neither the caller nor the record sees one. */
function withRedactedError(result: SingleEvaluationResult): SingleEvaluationResult {
  if (result.status === "skipped" && result.details) {
    return { ...result, details: redactSecretFragments(result.details) };
  }
  if (result.status !== "error") return result;

  return { ...result, details: evaluatorResultFailureOf(result).message };
}

/** The evaluate doors publish a thrown string as the detail. */
function detailOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  if (isJsonObject(error) && typeof error.message === "string") return error.message;

  return "Internal error";
}

function internalErrorResult(details: string): SingleEvaluationResult {
  return { status: "error", error_type: "INTERNAL_ERROR", details, traceback: [] };
}

/**
 * Resolves the project's cascade-configured DEFAULT and EMBEDDINGS models into
 * the `{ defaultModel, embeddingsModel }` shape `getEvaluatorDefaultSettings`
 * consumes for its `model` / `embeddings_model` fields.
 */
const resolveEvaluatorSettingsDefaults = async (
  app: EvaluationApi,
  projectId: string,
): Promise<{ defaultModel: string | null; embeddingsModel: string | null }> => {
  const [defaultModel, embeddingsModel] = await Promise.all([
    app.findModelForFeature({ projectId, featureKey: "evaluator.create_default" }),
    app.findModelForFeature({
      projectId,
      featureKey: "analytics.topic_clustering_embeddings",
    }),
  ]);

  return { defaultModel, embeddingsModel };
};
