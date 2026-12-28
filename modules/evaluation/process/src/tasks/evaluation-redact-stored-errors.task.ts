import {
  redactStoredErrorsOfProjects,
  type StoredErrorProjectSources,
} from "@langwatch/evaluation-contract/stored-error-project-redaction";
import { createLogger } from "@langwatch/observability";
import { Task } from "@langwatch/task";

const logger = createLogger("langwatch:evaluation:redact-stored-errors");

/** Spec: modules/evaluation/specs/evaluation-service.feature */
export class EvaluationRedactStoredErrorsTask extends Task {
  readonly name = "evaluation-redact-stored-errors";
  readonly description =
    "Redacts keys in stored evaluation run errors of the projects named; a dry run unless --apply, or --delete-expired.";

  private constructor(private readonly sources: StoredErrorProjectSources) {
    super();
  }

  static create(sources: StoredErrorProjectSources): EvaluationRedactStoredErrorsTask {
    return new EvaluationRedactStoredErrorsTask(sources);
  }

  run(input: { args: readonly string[]; signal: AbortSignal }): Promise<void> {
    // Printed as well: a console log level above info would hide a dry run's only answer.
    const log = (outcome: object) => {
      logger.info(outcome, "stored errors of a project");
      process.stdout.write(`${JSON.stringify(outcome)}\n`);
    };
    return redactStoredErrorsOfProjects({ ...this.sources, ...input, task: this.name, log });
  }
}
