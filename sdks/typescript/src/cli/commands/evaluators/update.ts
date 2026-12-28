import chalk from "chalk";

import { EvaluatorsApiService } from "@/client-sdk/services/evaluators";
import type { EvaluatorResponse, UpdateEvaluatorBody } from "@/client-sdk/services/evaluators";

import { resolveCredentials } from "../../utils/apiKey";
import { commandValidationError } from "../../utils/errorOutput";
import type { CommandResult } from "../../utils/output";
import { createSpinner } from "../../utils/spinner";
import { failSpinner } from "../../utils/spinnerError";
import { readCodeFile, readCodeInputs, readDecisionAsks, refuse } from "./evaluatorFlags";
import { readFailOnUpdate } from "./failOn";
import { exactLookupMissError } from "./findEvaluator";

type UpdateEvaluatorOptions = {
  name?: string;
  settings?: string;
  failOn?: string;
  decisionAsks?: string;
  code?: string;
  input?: string[];
  commitMessage?: string;
};

/** The program and inputs to change; the ones left out keep what is saved. */
const codeConfigOf = ({ code, input, settings }: UpdateEvaluatorOptions) => {
  if (settings !== undefined && (code !== undefined || input?.length)) {
    refuse("--settings is for a built-in evaluator; --code and --input are for a code one", [
      "settings",
      "code",
      "input",
    ]);
  }
  return {
    ...(code === undefined ? {} : { code: readCodeFile(code) }),
    ...(input?.length ? { inputs: readCodeInputs(input) } : {}),
  };
};

/** Flags of another kind of evaluator would be saved and never read, so they are refused. */
const refuseOtherKind = (type: string, { code, input, settings }: UpdateEvaluatorOptions) => {
  if (type !== "code" && (code !== undefined || input?.length)) {
    const own = type === "workflow" ? "change its workflow instead" : "change it with --settings";
    refuse(`--code and --input are for a code evaluator; this one is not, so ${own}`, [
      "code",
      "input",
    ]);
  }
  if (type === "code" && settings !== undefined) {
    refuse("--settings is for a built-in evaluator; change a code one with --code and --input", [
      "settings",
    ]);
  }
};

/** The extra questions to save; `none` clears them. */
const decisionAsksUpdate = (value: string | undefined): UpdateEvaluatorBody["decisionAsks"] => {
  if (value === undefined) return undefined;
  return value === "none" ? null : readDecisionAsks(value);
};

/**
 * Returns the updated evaluator rather than printing it: the output port
 * renders it in whatever format the caller asked for (utils/output.ts).
 */
export const updateEvaluatorCommand = async (
  idOrSlug: string,
  options: UpdateEvaluatorOptions,
): Promise<CommandResult | void> => {
  const failOn = options.failOn === undefined ? undefined : readFailOnUpdate(options.failOn);
  const decisionAsks = decisionAsksUpdate(options.decisionAsks);
  const codeConfig = codeConfigOf(options);

  await resolveCredentials();

  const service = new EvaluatorsApiService();

  const resolveSpinner = createSpinner(`Finding evaluator "${idOrSlug}"...`).start();

  let evaluator: EvaluatorResponse;
  try {
    evaluator = await service.get(idOrSlug);
    resolveSpinner.succeed(`Found evaluator "${evaluator.name}"`);
  } catch (error) {
    failSpinner({
      spinner: resolveSpinner,
      error: exactLookupMissError({ error, reference: idOrSlug }),
      action: `find evaluator "${idOrSlug}"`,
    });
    process.exit(1);
  }

  refuseOtherKind(evaluator.type, options);

  const updateSpinner = createSpinner(`Updating evaluator...`).start();

  let updated: EvaluatorResponse;
  try {
    const body: UpdateEvaluatorBody = {};
    if (options.name !== undefined) body.name = options.name;
    if (options.commitMessage !== undefined) body.commitMessage = options.commitMessage;
    if (failOn !== undefined) body.failOn = failOn;
    if (decisionAsks !== undefined) body.decisionAsks = decisionAsks;
    if (Object.keys(codeConfig).length > 0) body.config = codeConfig;
    if (options.settings !== undefined) {
      // The canonical config shape is { evaluatorType, settings }: the parsed
      // JSON must land under config.settings, not at the top level of config,
      // or the server merges it as dead top-level keys while config.settings
      // keeps the old values and the update silently does nothing effective.
      body.config = {
        settings: JSON.parse(options.settings) as Record<string, unknown>,
      };
    }

    updated = await service.update(evaluator.id, body);

    updateSpinner.succeed(
      `Updated evaluator "${chalk.cyan(updated.name)}" ${chalk.gray(`(slug: ${updated.slug ?? "—"})`)}`,
    );
  } catch (error) {
    // Route BOTH failure kinds through failSpinner: a direct spinner.fail()
    // prints nothing in --json/--jq/agent mode (spinners are silent there),
    // so an invalid --settings would exit 1 with no machine-readable error.
    // No explicit `format`: see traces/search.ts — the preAction hook covers
    // every spelling; the `-f` commander default must not override it.
    failSpinner({
      spinner: updateSpinner,
      error:
        error instanceof SyntaxError
          ? commandValidationError("--settings must be valid JSON")
          : error,
      action: "update evaluator",
    });
    process.exit(1);
  }

  return {
    data: updated,
    table: () => {
      // The spinner's success line is the human output.
    },
  };
};
