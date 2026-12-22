import chalk from "chalk";

import {
  CreditsApiService,
  type CreditsRead,
} from "@/client-sdk/services/credits/credits-api.service";
import {
  type LangWatchModel,
  type ModelPricing,
  ModelsApiError,
  ModelsApiService,
} from "@/client-sdk/services/models/models-api.service";
import { requestedProject } from "@/internal/credentialContext";

import { resolveCredentials } from "../../utils/apiKey";
import {
  commandValidationError,
  readCommandError,
  reportCommandError,
} from "../../utils/errorOutput";
import { formatTable } from "../../utils/formatting";
import { savedGatewayUrl } from "../../utils/governance/config";
import type { CommandResult } from "../../utils/output";
import { createSpinner } from "../../utils/spinner";
import { failSpinner } from "../../utils/spinnerError";

/** The PII model answers redact, not Decisions; every other LangWatch model answers Decisions. */
const PII_MODEL_PREFIX = "langwatch/pii-";
/** Judge answers only chat completions and Responses in your schema, so `try` cannot ask it. */
const JUDGE_MODEL_PREFIX = "langwatch/judge-";

/** The gateway reads the project from the key, so a named `--project` would be silently dropped. */
function refuseNamedProject(): void {
  const named = requestedProject()?.trim();
  if (!named) return;
  reportCommandError({
    error: commandValidationError(
      "The LangWatch gateway reads the project from the API key, so --project is not sent. Use an API key bound to that one project.",
      { project: named },
    ),
  });
  process.exit(1);
}

const usd = (value: number): string => `$${Number(value.toFixed(4))}`;

/** One model's listed price in its own unit, e.g. `$0.37 / 1M input tokens, output free`. */
export function priceOf(pricing: ModelPricing | undefined): string {
  if (!pricing) return "-";
  const average = pricing.is_average ? " (average)" : "";
  if (pricing.per_1m_characters_usd !== undefined) {
    return `${usd(pricing.per_1m_characters_usd)} / 1M characters${average}`;
  }
  const input = pricing.input_per_1m_tokens_usd ?? 0;
  const tiered = (pricing.tiers?.length ?? 0) > 1 ? " (from, tiered)" : "";
  const output = pricing.output_per_1m_tokens_usd ?? 0;
  const outputText = output === 0 ? "output free" : `${usd(output)} / 1M output`;
  return `${usd(input)} / 1M input${tiered}, ${outputText}${average}`;
}

/** The models helper on LANGWATCH_GATEWAY_URL, else on the gateway saved for `endpoint`. */
function modelsService({ endpoint }: { endpoint: string }): ModelsApiService {
  // An exported but empty LANGWATCH_GATEWAY_URL means unset, so it falls through.
  const exported = process.env.LANGWATCH_GATEWAY_URL?.trim();
  const gatewayUrl =
    exported === undefined || exported === "" ? savedGatewayUrl({ endpoint }) : exported;
  return new ModelsApiService({ endpoint, gatewayUrl });
}

function printModels(models: LangWatchModel[]): void {
  console.log();
  if (models.length === 0) {
    console.log(chalk.gray("This key can call no LangWatch models."));
    return;
  }
  formatTable({
    data: models.map((model) => ({ Model: model.id, Price: priceOf(model.pricing) })),
    headers: ["Model", "Price"],
    colorMap: { Model: chalk.cyan },
  });
}

export const listModelsCommand = async (): Promise<CommandResult | void> => {
  refuseNamedProject();
  const { endpoint } = await resolveCredentials();
  const spinner = createSpinner("Fetching LangWatch models...").start();
  try {
    const models = await modelsService({ endpoint }).list();
    spinner.succeed(`Found ${models.length} LangWatch model${models.length === 1 ? "" : "s"}`);
    return { data: models, table: () => printModels(models) };
  } catch (error) {
    failSpinner({ spinner, error: gatewayRefusalOf(error), action: "list LangWatch models" });
    process.exit(1);
  }
};

/** A gateway refusal as a handled error, so `-f json` prints its `code` on stdout. */
const gatewayRefusalOf = (error: unknown): unknown =>
  error instanceof ModelsApiError
    ? {
        isLangWatchHandledError: true,
        code: error.code ?? `status_${error.status ?? 0}`,
        kind: error.code ?? `status_${error.status ?? 0}`,
        message: error.message,
        httpStatus: error.status ?? 0,
        meta: {},
        isHandled: error.code !== undefined,
        retryable: false,
      }
    : error;

const isPermissionRefusal = (error: unknown): boolean => {
  if (typeof error !== "object" || error === null) return false;
  const refusal = error as { code?: unknown; httpStatus?: unknown; status?: unknown };
  return (
    refusal.code === "permission_denied" ||
    refusal.code === "api_key_permission_denied" ||
    refusal.httpStatus === 403 ||
    refusal.status === 403
  );
};

const NEEDS_ORGANIZATION_VIEW =
  "It needs the organization:view permission at the organization. Use an organization API key, or run langwatch login --device --management, which asks for Organization Read.";

function printCredits(credits: CreditsRead): void {
  console.log();
  if (!credits.available) {
    console.log(chalk.gray("Credits are not available for this organization."));
    if (credits.balanceUsd > 0)
      console.log(`Credits        ${chalk.bold(usd(credits.balanceUsd))}`);
    return;
  }
  const { autoTopUp } = credits;
  console.log(
    `Credits        ${chalk.bold(usd(credits.balanceUsd))}${credits.runningLow ? chalk.yellow("  running low") : ""}`,
  );
  console.log(
    `Paid by        ${credits.payer}, ${usd(credits.spentFromCreditsThisMonthUsd)} from credits this month`,
  );
  const topUp =
    autoTopUp.status === "on"
      ? `on: adds ${usd(autoTopUp.amountUsd ?? 0)} when the balance falls below ${usd(autoTopUp.thresholdUsd ?? 0)}`
      : autoTopUp.status;
  console.log(`Auto top-up    ${topUp}`);
  const limit = autoTopUp.monthlyLimitUsd === null ? "none" : usd(autoTopUp.monthlyLimitUsd);
  const reached = autoTopUp.limitReached ? chalk.yellow(", reached") : "";
  console.log(
    `Monthly limit  ${limit} (${usd(autoTopUp.chargedThisMonthUsd)} charged this month${reached})`,
  );
}

export const modelsCreditsCommand = async (): Promise<CommandResult | void> => {
  await resolveCredentials();
  const spinner = createSpinner("Reading credits...").start();
  try {
    const credits = await new CreditsApiService().get();
    spinner.succeed("Read the organization's credits");
    return { data: credits, table: () => printCredits(credits) };
  } catch (error) {
    const refusal = isPermissionRefusal(error)
      ? {
          ...readCommandError(error),
          isLangWatchHandledError: true,
          suggestions: [NEEDS_ORGANIZATION_VIEW],
        }
      : error;
    failSpinner({ spinner, error: refusal, action: "read credits" });
    process.exit(1);
  }
};

export interface TryModelOptions {
  input?: string;
}

/** What one try answered: a yes probability from Decisions, or the redacted text from PII. */
type TryAnswer =
  | { model: string; question: string; probability: number | null; kind?: string; answer: unknown }
  | { model: string; text: string; answer: unknown };

async function askModel({
  endpoint,
  model,
  question,
  input,
}: {
  endpoint: string;
  model: string;
  question: string;
  input?: string;
}): Promise<TryAnswer> {
  const service = modelsService({ endpoint });
  if (model.startsWith(PII_MODEL_PREFIX)) {
    const answer = await service.pii.redact({ text: question });
    return { model, text: answer.text, answer };
  }
  const answer = await service.decide({
    model,
    state: input ?? question,
    questions: [{ type: "predicate", name: "answer", instructions: question }],
  });
  const first = answer.answers[0];
  const probability = typeof first?.probability === "number" ? first.probability : null;
  return { model, question, probability, kind: first?.type, answer };
}

function printTry(result: TryAnswer): void {
  console.log();
  if ("text" in result) {
    console.log(result.text);
    return;
  }
  const yes =
    result.probability === null
      ? `no answer${result.kind ? ` (${result.kind})` : ""}`
      : `${Math.round(result.probability * 100)}% yes`;
  console.log(`${chalk.cyan(result.model)}: ${chalk.bold(yes)}  (${result.question})`);
}

export const tryModelCommand = async (
  model: string,
  question: string,
  options: TryModelOptions = {},
): Promise<CommandResult | void> => {
  refuseNamedProject();
  if (model.startsWith(JUDGE_MODEL_PREFIX)) {
    reportCommandError({
      error: commandValidationError(
        `${model} answers in your JSON schema on chat completions or Responses, so models try cannot ask it. Call it from an OpenAI client with response_format: https://langwatch.ai/docs/ai-gateway/langwatch-models`,
      ),
    });
    process.exit(1);
  }
  if (model.startsWith(PII_MODEL_PREFIX) && options.input !== undefined) {
    reportCommandError({
      error: commandValidationError(
        `${model} redacts the text you pass as its argument; it takes no --input. Run: langwatch models try ${model} "<text>"`,
      ),
    });
    process.exit(1);
  }
  const { endpoint } = await resolveCredentials();
  const spinner = createSpinner(`Asking ${model}...`).start();
  try {
    const result = await askModel({ endpoint, model, question, input: options.input });
    spinner.succeed(`${model} answered`);
    return { data: result, table: () => printTry(result) };
  } catch (error) {
    failSpinner({ spinner, error: gatewayRefusalOf(error), action: `ask ${model}` });
    process.exit(1);
  }
};
