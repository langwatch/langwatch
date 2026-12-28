import chalk from "chalk";

import { EvaluatorsApiService } from "@/client-sdk/services/evaluators";
import type { CreateEvaluatorBody } from "@/client-sdk/services/evaluators";

import { resolveCredentials } from "../../utils/apiKey";
import { commandValidationError, reportCommandError } from "../../utils/errorOutput";
import type { CommandResult } from "../../utils/output";
import { createSpinner } from "../../utils/spinner";
import { failSpinner } from "../../utils/spinnerError";
import { shellQuote } from "../../utils/timeWindow";
import { closestEvaluatorTypes, isValidEvaluatorType } from "./catalog";
import {
  readCodeFile,
  readCodeInputs,
  readDecisionAsks,
  readJsonObject,
  refuse,
} from "./evaluatorFlags";
import { readFailOn } from "./failOn";

type CreateEvaluatorOptions = {
  type?: string;
  code?: string;
  input?: string[];
  settings?: string;
  failOn?: string;
  decisionAsks?: string;
  workflowId?: string;
};

/** A built-in evaluator, its catalogue type checked before any network call. */
const builtInEvaluatorBody = (
  name: string,
  { type = "", settings, failOn, decisionAsks }: CreateEvaluatorOptions,
): CreateEvaluatorBody => {
  // A type slug the platform would reject fails HERE, before any network
  // round-trip, with the closest real slugs in the message and the same
  // reason shape the server's 422 carries (meta.field / expected / received).
  if (!isValidEvaluatorType(type)) {
    const closest = closestEvaluatorTypes(type);
    reportCommandError({
      error: {
        ...commandValidationError(
          `Unknown evaluator type "${type}". Closest matches: ${closest.join(", ")}. Run \`langwatch evaluator types\` for the full list.`,
          { fields: ["type"] },
        ),
        reasons: [
          {
            kind: "schema_failure",
            meta: {
              field: "type",
              expected: closest,
              received: type,
            },
          },
        ],
      },
    });
    process.exit(1);
  }
  return {
    name,
    config: {
      evaluatorType: type,
      ...(settings === undefined
        ? {}
        : { settings: readJsonObject(settings, "--settings", "settings") }),
    },
    ...(failOn === undefined ? {} : { failOn: readFailOn(failOn) }),
    ...(decisionAsks === undefined ? {} : { decisionAsks: readDecisionAsks(decisionAsks) }),
  };
};

/** A custom code evaluator: the program from a file, its inputs from the flags. */
const codeEvaluatorBody = (name: string, options: CreateEvaluatorOptions): CreateEvaluatorBody => {
  const inputs = readCodeInputs(options.input);
  if (inputs.length === 0) {
    refuse("A code evaluator needs at least one --input (e.g. --input output)", ["input"]);
  }
  return { name, type: "code", config: { code: readCodeFile(options.code ?? ""), inputs } };
};

/** The create body of the one kind the flags name; flags of another kind are refused. */
const createBody = (name: string, options: CreateEvaluatorOptions): CreateEvaluatorBody => {
  const { type, code, workflowId, input, settings, failOn, decisionAsks } = options;
  if ([type, code, workflowId].filter((kind) => kind !== undefined).length !== 1) {
    refuse(
      "Pass exactly one of --type <evaluatorType> (a built-in evaluator), --code <file> (a custom code evaluator) or --workflow-id <id> (a workflow)",
      ["type", "code", "workflowId"],
    );
  }
  if (code === undefined && input?.length) {
    refuse("--input declares a code evaluator's inputs; no other kind takes it", ["input"]);
  }
  if (type === undefined && [settings, failOn, decisionAsks].some((flag) => flag !== undefined)) {
    refuse("--settings, --fail-on and --decision-asks are only for a built-in --type", [
      "settings",
      "failOn",
      "decisionAsks",
    ]);
  }
  if (workflowId !== undefined) return { name, type: "workflow", config: {}, workflowId };
  return code === undefined
    ? builtInEvaluatorBody(name, options)
    : codeEvaluatorBody(name, options);
};

/**
 * Returns the created evaluator rather than printing it: the output port
 * renders it in whatever format the caller asked for (utils/output.ts).
 */
export const createEvaluatorCommand = async (
  name: string,
  options: CreateEvaluatorOptions,
): Promise<CommandResult | void> => {
  const body = createBody(name, options);

  await resolveCredentials();

  const service = new EvaluatorsApiService();
  const spinner = createSpinner(`Creating evaluator "${name}"...`).start();

  let evaluator: Awaited<ReturnType<EvaluatorsApiService["create"]>>;
  try {
    evaluator = await service.create(body);

    spinner.succeed(
      `Created evaluator "${chalk.cyan(evaluator.name)}" ${chalk.gray(`(slug: ${evaluator.slug ?? "—"})`)}`,
    );
  } catch (error) {
    // No explicit `format`: see traces/search.ts — the preAction hook covers
    // every spelling; the `-f` commander default must not override it.
    failSpinner({ spinner, error, action: "create evaluator" });
    process.exit(1);
  }

  return {
    data: evaluator,
    table: () => {
      const next = `langwatch monitor create ${shellQuote(evaluator.name)} --evaluator-id ${evaluator.id}`;
      console.log(`  ${chalk.gray("ID:")}            ${chalk.green(evaluator.id)}`);
      console.log(`  ${chalk.gray("Judge traffic:")} ${chalk.cyan(next)}`);
      if (evaluator.platformUrl) {
        console.log(`  ${chalk.bold("View:")}          ${chalk.underline(evaluator.platformUrl)}`);
      }
    },
  };
};
