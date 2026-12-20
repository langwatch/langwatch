import type { ExperimentDspyRepository } from "./experiment-dspy.repository.ts";
import type { ExperimentPeopleRepository } from "./experiment-people.repository.ts";
import type { ExperimentResultFeedbackRepository } from "./experiment-result-feedback.repository.ts";
import type { ExperimentRunSizeRepository } from "./experiment-run-size.repository.ts";
import type { ExperimentRunProcessingStores } from "./experiment-run.repositories.ts";
import type { ExperimentRunRepository } from "./experiment-run.repository.ts";
import type { ExperimentStoredErrorRepository } from "./experiment-stored-error.repository.ts";
import type { ExperimentRepository } from "./experiment.repository.ts";

/** The rows experiment reads and writes, chosen once at boot from one tier. */
export interface ExperimentRepositories {
  readonly experiments: ExperimentRepository;
  /** Historical runs, with each run's workflow version beside it. */
  readonly runHistory: ExperimentRunRepository;
  /** How big experiments' runs are, without their content. */
  readonly runSizes: ExperimentRunSizeRepository;
  readonly dspySteps: ExperimentDspyRepository;
  readonly people: ExperimentPeopleRepository;
  /** People's thumbs and comments on stored outputs. */
  readonly resultFeedback: ExperimentResultFeedbackRepository;
  readonly runProcessing: ExperimentRunProcessingStores;
  /** Stored results whose error texts may hold a key, for the redaction step. */
  readonly storedErrors: ExperimentStoredErrorRepository;
}
