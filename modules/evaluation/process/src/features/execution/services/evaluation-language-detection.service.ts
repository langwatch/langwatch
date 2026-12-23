import type {
  EvaluatorApi,
  EvaluatorDefinition,
  EvaluatorTypes,
  SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { OnlineEvaluationSpendReference } from "@langwatch/gateway-contract";
import { EvaluatorConfigError } from "@langwatch/model-provider-contract";
import { createLogger, type Logger } from "@langwatch/observability";

import {
  LanguageDetectionRouteMissingError,
  NLPGO_VERSION_HEADER,
} from "../../../channels/language-detection.channel.ts";
import {
  type EvaluatorInstallEnvironment,
  findLangevalsLanguageDetectionUnavailability,
  unavailableEvaluatorMessage,
} from "../../../rules/evaluator-availability-service.rules.ts";
import type { LangevalsEvaluatorService } from "../../evaluators/services/langevals-evaluator.service.ts";
import type { EvaluationLangevalsRunService } from "./evaluation-langevals-run.service.ts";

export const LANGUAGE_DETECTION_EVALUATOR = "lingua/language_detection";

type LanguageDetectionRun = {
  evaluator: EvaluatorDefinition<EvaluatorTypes>;
  projectId: string;
  data: Record<string, unknown>;
  settings: Record<string, unknown> | undefined;
  idempotencyKey: string | undefined;
  signal: AbortSignal | undefined;
  droppedCategories: string[];
  onlineEvaluation: OnlineEvaluationSpendReference | undefined;
};

type EvaluationLanguageDetectionDeps = {
  /** The evaluator client at nlpgo's address; absent, langevals answers. */
  languageDetectionClient?: Pick<LangevalsEvaluatorService, "evaluate"> | undefined;
  langevalsRun: Pick<EvaluationLangevalsRunService, "run">;
  evaluators: Pick<EvaluatorApi, "augmentResult">;
  installEnvironment: EvaluatorInstallEnvironment;
  logger?: Pick<Logger, "info">;
};

/**
 * Language detection, in nlpgo (ADR-279). langevals answers only where nlpgo has no route for it;
 * any other failure keeps the retry rules evaluations have. Only the log says which one ran.
 */
export class EvaluationLanguageDetectionService {
  static create(deps: EvaluationLanguageDetectionDeps): EvaluationLanguageDetectionService {
    return new EvaluationLanguageDetectionService(deps);
  }

  private readonly logger: Pick<Logger, "info">;

  private constructor(private readonly deps: EvaluationLanguageDetectionDeps) {
    this.logger = deps.logger ?? createLogger("langwatch:evaluation:language-detection");
  }

  async run(run: LanguageDetectionRun): Promise<SingleEvaluationResult> {
    const { projectId, data, settings, droppedCategories } = run;
    const client = this.deps.languageDetectionClient;
    if (!client) return this.#runOnLangevals({ run, nlpgoVersion: null });
    let nlpgoVersion: string | null = null;
    let result: SingleEvaluationResult;
    try {
      result = await client.evaluate({
        evaluatorType: LANGUAGE_DETECTION_EVALUATOR,
        data: { input: data.input, output: data.output },
        settings: settings ?? {},
        env: {},
        signal: run.signal,
        onResponse: ({ headers }) => (nlpgoVersion = headers.get(NLPGO_VERSION_HEADER)),
      });
    } catch (error) {
      if (!(error instanceof LanguageDetectionRouteMissingError)) throw error;
      return this.#runOnLangevals({ run, nlpgoVersion: error.nlpgoVersion });
    }
    this.logger.info({ projectId, engine: "nlpgo", nlpgoVersion }, "language detection answered");
    return this.deps.evaluators.augmentResult({
      evaluatorType: LANGUAGE_DETECTION_EVALUATOR,
      mappedData: data,
      settings,
      droppedCategories,
      result,
    });
  }

  async #runOnLangevals({
    run,
    nlpgoVersion,
  }: {
    run: LanguageDetectionRun;
    nlpgoVersion: string | null;
  }): Promise<SingleEvaluationResult> {
    const unavailability = findLangevalsLanguageDetectionUnavailability({
      environment: this.deps.installEnvironment,
    });
    if (unavailability) {
      throw new EvaluatorConfigError(unavailableEvaluatorMessage({ unavailability }), {
        meta: { evaluatorType: LANGUAGE_DETECTION_EVALUATOR },
      });
    }
    const result = await this.deps.langevalsRun.run({
      ...run,
      evaluatorType: LANGUAGE_DETECTION_EVALUATOR,
    });
    const { projectId } = run;
    this.logger.info(
      { projectId, engine: "langevals", nlpgoVersion },
      "language detection answered",
    );
    return result;
  }
}
