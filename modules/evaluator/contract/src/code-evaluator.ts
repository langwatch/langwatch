import type { Named } from "@langwatch/module";
import { z } from "zod";

const codeEvaluatorFieldSchemaDefinition = z
  .object({
    identifier: z.string().min(1),
    type: z.string().min(1),
  })
  .strict();
export interface CodeEvaluatorFieldSchema extends Named<
  typeof codeEvaluatorFieldSchemaDefinition
> {}
export const codeEvaluatorFieldSchema: CodeEvaluatorFieldSchema =
  codeEvaluatorFieldSchemaDefinition;
const codeEvaluatorConfigSchemaDefinition = z
  .object({
    code: z.string().min(1),
    inputs: z.array(codeEvaluatorFieldSchema).min(1),
    outputs: z.array(codeEvaluatorFieldSchema).min(1),
  })
  .strict();
export interface CodeEvaluatorConfigSchema extends Named<
  typeof codeEvaluatorConfigSchemaDefinition
> {}
export const codeEvaluatorConfigSchema: CodeEvaluatorConfigSchema =
  codeEvaluatorConfigSchemaDefinition;
export type CodeEvaluatorConfig = z.infer<typeof codeEvaluatorConfigSchema>;

export type CodeEvaluatorExecutionInput = {
  projectId: string;
  evaluatorId: string;
  /** The version whose code runs; absent or null, the latest. */
  version?: number | null;
  /** Code still being written, run in place of any saved version; `evaluatorId` is not read. */
  unsaved?: CodeEvaluatorConfig | undefined;
  data: Record<string, unknown>;
  traceId?: string;
  parentCausalityDepth?: number;
  parentTrace?: { traceId: string; parentSpanId: string };
  /** The member the run acts as, when one started it; absent, the run key has no owner. */
  principal?: { userId: string } | undefined;
  /** The caller stopped waiting, as a guardrail does at its deadline: no run starts after it. */
  signal?: AbortSignal | undefined;
  /** How long the caller waits for the answer; absent, as long as the engine call can take. */
  answerWithinMs?: number | undefined;
  /**
   * Run as an online evaluation's code engine (ADR-242): every variable the code declares must
   * be supplied, the code is stopped after `timeoutMs`, and each result field must have its type.
   * Absent, a missing variable reads as empty text and result fields are coerced, as before.
   */
  engineRun?: { timeoutMs: number } | undefined;
  /**
   * False where the caller retries a pending run key itself (a queued online run): the key is
   * not waited for here, and its retryable refusal is thrown instead of answered as an error.
   * Its code starts after the runs somebody waits for.
   */
  waitForPendingGrant?: boolean | undefined;
};

/** The fixed result fields a stored code evaluator may return. */
export const codeEvaluatorOutputFields = [
  { identifier: "details", type: "str" },
  { identifier: "passed", type: "bool" },
  { identifier: "score", type: "float" },
  { identifier: "label", type: "str" },
] as const;

/** A code evaluator's config with the full result contract, as the editor stores it. */
export function withCodeEvaluatorOutputFields<T extends Record<string, unknown>>(
  config: T,
): T & { outputs: CodeEvaluatorConfig["outputs"] } {
  return { ...config, outputs: codeEvaluatorOutputFields.map((field) => ({ ...field })) };
}

const isContractOutputField = (field: { identifier: string; type: string }): boolean =>
  codeEvaluatorOutputFields.some(
    (fixed) => fixed.identifier === field.identifier && fixed.type === field.type,
  );

/**
 * A code evaluator's config as a create names it. The result fields are the fixed
 * contract, so they may be left out; any that are named must belong to it.
 */
const codeEvaluatorCreateConfigSchemaDefinition = z
  .object({
    code: z.string().min(1),
    inputs: z.array(codeEvaluatorFieldSchema).min(1),
    outputs: z.array(codeEvaluatorFieldSchema).optional(),
  })
  .strict()
  .superRefine((config, ctx) => {
    if (!config.outputs || config.outputs.every(isContractOutputField)) return;
    ctx.addIssue({
      code: "custom",
      path: ["outputs"],
      message:
        "A code evaluator's outputs are fixed: passed (bool), score (float), label (str) and details (str). Leave them out or name only those.",
    });
  });
export interface CodeEvaluatorCreateConfigSchema extends Named<
  typeof codeEvaluatorCreateConfigSchemaDefinition
> {}
export const codeEvaluatorCreateConfigSchema: CodeEvaluatorCreateConfigSchema =
  codeEvaluatorCreateConfigSchemaDefinition;

/** The editor seed for a new stored code evaluator. */
export const defaultCodeEvaluatorConfig: CodeEvaluatorConfig = {
  code: `class Code:
    def __call__(self, output: str, expected_output: str):
        # Return any subset of: passed, score, label, details.
        passed = output.strip() == expected_output.strip()

        return {"passed": passed, "score": 1.0 if passed else 0.0}
`,
  inputs: [
    { identifier: "output", type: "str" },
    { identifier: "expected_output", type: "str" },
  ],
  outputs: codeEvaluatorOutputFields.map((field) => ({ ...field })),
};

/** The built-in evaluators that run as code; their programs are the `./exact-checks` subpath. */
export const EXACT_CHECK_TYPES = [
  "langevals/exact_match",
  "langevals/basic",
  "langevals/competitor_blocklist",
  "langevals/valid_format",
  "ragas/context_precision",
  "ragas/context_recall",
  "ragas/context_f1",
] as const;

export type ExactCheckType = (typeof EXACT_CHECK_TYPES)[number];

export const isExactCheckType = (evaluatorType: string): evaluatorType is ExactCheckType =>
  (EXACT_CHECK_TYPES as readonly string[]).includes(evaluatorType);

/** The error type of a run the code engine cannot do on this server at all. */
export const EXACT_CHECK_ENGINE_UNAVAILABLE = "ExactCheckEngineUnavailable";

const RUNS_AS_CODE = "This check runs as code, and";
/** Why it cannot, as its reader is told (ADR-292). None holds a setting or a judged text. */
export const EXACT_CHECK_UNAVAILABLE_TEXTS = {
  settings_not_accepted:
    "This check was saved with a setting it does not accept. Open the evaluator, correct its settings and save it.",
  /** A streamed chunk waits less than a Python process takes to start. */
  no_time_for_the_sandbox:
    "This check runs as code, which takes longer to start than a streamed chunk can wait. Set the guardrail to run after the model call, so that the whole answer is checked.",
  engine_not_configured: `${RUNS_AS_CODE} this LangWatch server has no NLP service to run it.`,
  code_blocks_disabled: `${RUNS_AS_CODE} running code is switched off on this LangWatch server.`,
  code_runner_missing: `${RUNS_AS_CODE} this LangWatch server has no Python to run it.`,
  library_missing: `${RUNS_AS_CODE} this LangWatch server's Python has no library it needs.`,
} as const;
export type ExactCheckUnavailability = keyof typeof EXACT_CHECK_UNAVAILABLE_TEXTS;

/** The node error type of a code runner that was never started. */
const CODE_RUNNER_UNAVAILABLE = "code_runner_unavailable";
const CODE_BLOCKS_DISABLED = /^code blocks are disabled:/;
/** How Go reports that there is no interpreter; an overloaded server fails to start one too. */
const INTERPRETER_MISSING =
  /^(?:fork\/exec |exec: ).*(?:executable file not found|no such file or directory|permission denied)/;

/** Why code could not start on this server at all, or "started" for any other failed run. */
export function codeUnavailabilityOf(
  error: { type?: string | undefined; message: string } | undefined,
): Extract<ExactCheckUnavailability, "code_blocks_disabled" | "code_runner_missing"> | "started" {
  if (!error) return "started";
  if (CODE_BLOCKS_DISABLED.test(error.message)) return "code_blocks_disabled";
  const isRunnerMissing =
    error.type === CODE_RUNNER_UNAVAILABLE || INTERPRETER_MISSING.test(error.message);
  return isRunnerMissing ? "code_runner_missing" : "started";
}

export const CODE_EVALUATOR_CHECK_PREFIX = "code/";
export const isCodeEvaluatorCheckType = (value: string): boolean =>
  value.startsWith(CODE_EVALUATOR_CHECK_PREFIX);
/** The evaluator id a `code/…` check type names; any other check type is refused. */
export const getCodeEvaluatorId = (value: string): string => {
  if (!isCodeEvaluatorCheckType(value)) {
    throw new Error(`"${value}" is not a code evaluator check type`);
  }
  return value.slice(CODE_EVALUATOR_CHECK_PREFIX.length);
};
