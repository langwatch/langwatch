import {
  OnlineEvaluationTestUnavailableError,
  type OnlineEvaluationSampleRows,
  type OnlineEvaluationSampleRowsInput,
} from "@langwatch/evaluation-contract";
import { type ModelProviderApi, structuredFailureOf } from "@langwatch/model-provider-contract";

import {
  SAMPLE_ROWS_SYSTEM_PROMPT,
  sampleAnswerSchemaOf,
  samplePromptOf,
  sampleRowsOf,
} from "../../../rules/evaluation-sample-rows.rules.ts";
import type { EvaluationEditorFlagService } from "./evaluation-editor-flag.service.ts";

type EvaluationSampleRowsDeps = Readonly<{
  flag: Pick<EvaluationEditorFlagService, "isOn">;
  models: Pick<ModelProviderApi, "generateStructured">;
}>;

/** The project's fast model that already writes a dataset's rows from a description. */
const SAMPLE_FEATURE = {
  featureKey: "datasets.generator",
  role: "FAST",
  featureDisplayName: "Generate sample data",
} as const;
const SAMPLE_TIMEOUT_MS = 45_000;

/**
 * Makes the few rows an unsaved online evaluation is tried on when no trace matches it. One call to
 * the project's fast model, billed as its other calls are; nothing is stored.
 * @see modules/evaluation/specs/online-evaluation-sample-rows.feature
 */
export class EvaluationSampleRowsService {
  static create(deps: EvaluationSampleRowsDeps): EvaluationSampleRowsService {
    return new EvaluationSampleRowsService(deps);
  }

  private constructor(private readonly deps: EvaluationSampleRowsDeps) {}

  async generate(input: OnlineEvaluationSampleRowsInput): Promise<OnlineEvaluationSampleRows> {
    const { projectId, variables } = input;
    if (!(await this.deps.flag.isOn(projectId))) throw new OnlineEvaluationTestUnavailableError();
    const schema = sampleAnswerSchemaOf(variables);
    try {
      const answer = schema.parse(
        await this.deps.models.generateStructured({
          projectId,
          featureKey: SAMPLE_FEATURE.featureKey,
          schema,
          system: SAMPLE_ROWS_SYSTEM_PROMPT,
          prompt: samplePromptOf(input),
          timeoutMs: SAMPLE_TIMEOUT_MS,
          maxRetries: 1,
        }),
      );
      return sampleRowsOf({ answer, variables });
    } catch (error) {
      throw structuredFailureOf({
        error,
        feature: SAMPLE_FEATURE,
        invalidAnswer: "The model answered without valid sample rows",
      });
    }
  }
}
