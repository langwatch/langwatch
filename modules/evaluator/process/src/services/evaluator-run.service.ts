import {
  type CodeEvaluatorExecutionInput,
  type EvaluatorResultAugmentationInput,
  isExactCheckType,
  type NativeEvaluatorExecutionInput,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";

import { EvaluatorCodeService } from "./evaluator-code.service.ts";
import { EvaluatorExactCheckService } from "./evaluator-exact-check.service.ts";
import { EvaluatorNativeService } from "./evaluator-native.service.ts";

type EvaluatorRunOptions = Parameters<typeof EvaluatorCodeService.create>[0];

/** Runs an evaluator LangWatch executes itself, on the engine its type names. */
export class EvaluatorRunService {
  static create(options: EvaluatorRunOptions): EvaluatorRunService {
    return new EvaluatorRunService(options);
  }

  private readonly code: EvaluatorCodeService;
  private readonly exactChecks: EvaluatorExactCheckService;
  private readonly native = EvaluatorNativeService.create();

  private constructor(options: EvaluatorRunOptions) {
    this.code = EvaluatorCodeService.create(options);
    this.exactChecks = EvaluatorExactCheckService.create(options);
  }

  executeCode(input: CodeEvaluatorExecutionInput): Promise<SingleEvaluationResult> {
    return this.code.execute(input);
  }

  /** An exact check runs as a program on the code engine; every other native type in process. */
  executeNative(input: NativeEvaluatorExecutionInput): Promise<SingleEvaluationResult> {
    const { evaluatorType, data, exactCheck } = input;
    if (exactCheck && isExactCheckType(evaluatorType)) {
      return this.exactChecks.execute({ ...exactCheck, evaluatorType, data });
    }
    return this.native.execute(input);
  }

  augment(input: EvaluatorResultAugmentationInput): SingleEvaluationResult {
    return this.native.augment(input);
  }
}
