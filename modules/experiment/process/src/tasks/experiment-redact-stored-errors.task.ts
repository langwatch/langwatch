import {
  redactStoredErrorsOfProjects,
  type StoredErrorProjectSources,
} from "@langwatch/evaluation-contract/stored-error-project-redaction";
import { createLogger } from "@langwatch/observability";
import { Task } from "@langwatch/task";

const logger = createLogger("langwatch:experiment:redact-stored-errors");

/** Spec: modules/experiment/specs/experiment-error-redaction.feature */
export class ExperimentRedactStoredErrorsTask extends Task {
  readonly name = "experiment-redact-stored-errors";
  readonly description =
    "Redacts keys in stored experiment result errors of the projects named; a dry run unless --apply, or --delete-expired.";

  private constructor(private readonly sources: StoredErrorProjectSources) {
    super();
  }

  static create(sources: StoredErrorProjectSources): ExperimentRedactStoredErrorsTask {
    return new ExperimentRedactStoredErrorsTask(sources);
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
