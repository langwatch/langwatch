import {
  credentialPrincipalOfToken,
  principalOfCredential,
  projectCredentialOfRequest,
} from "@langwatch/api/rest";
import type { EvaluationApi, EvaluationServerConfig } from "@langwatch/evaluation-contract";
import { defineProcessModule, type PublishedProcessModule } from "@langwatch/process";
import { defineMigrationStep } from "@langwatch/upgrade/step";

import { EvaluationModule } from "./app/evaluation.app.ts";
import { evaluationChannels } from "./channels/evaluation-channels.registry.ts";
import { evaluationBatchEventing } from "./eventing/evaluation-batch.pipeline.ts";
import { evaluationCorrectionEventing } from "./eventing/evaluation-correction.pipeline.ts";
import { evaluationLifecycleEventing } from "./eventing/evaluation-lifecycle.pipeline.ts";
import { evaluationMicrobatchEventing } from "./eventing/evaluation-microbatch.pipeline.ts";
import { evaluationProcessingEventing } from "./eventing/evaluation-processing.pipeline.ts";
import { evaluationProviderSpendEventing } from "./eventing/evaluation-provider-spend.pipeline.ts";
import {
  EVALUATION_ID_INDEXES,
  EVALUATION_SECOND_ID_INDEXES,
} from "./repositories/clickhouse/clickhouse.evaluation-id-indexes.database.ts";
import { evaluationRepositories } from "./repositories/evaluation-repositories.registry.ts";
import { EvaluationStoredErrorRedactionService } from "./services/evaluation-stored-error-redaction.service.ts";
import { EvaluationStoredSizeService } from "./services/evaluation-stored-size.service.ts";
import { EvaluationRedactStoredErrorsTask } from "./tasks/evaluation-redact-stored-errors.task.ts";
import { evaluationReviewTrpcTransport } from "./transport/evaluation-review.trpc.ts";
import { evaluationTrpcTransport } from "./transport/evaluation.trpc.ts";
import { evaluationsLegacyRest } from "./transport/evaluations-legacy.rest.ts";
import { evaluatorTestRest } from "./transport/evaluator-test.rest.ts";
import { onlineEvaluationEstimateRest } from "./transport/online-evaluation-estimate.rest.ts";
import { onlineEvaluationResultsRest } from "./transport/online-evaluation-results.rest.ts";
import { onlineEvaluationTestRest } from "./transport/online-evaluation-test.rest.ts";

export const evaluationProcessModule: PublishedProcessModule<
  "evaluation",
  EvaluationApi,
  EvaluationServerConfig
> = defineProcessModule("evaluation")
  .withRepositories(evaluationRepositories)
  .withChannels(evaluationChannels)
  .withApi(EvaluationModule)
  .withTransports(
    evaluationTrpcTransport,
    evaluationReviewTrpcTransport,
    evaluationsLegacyRest,
    onlineEvaluationEstimateRest,
    onlineEvaluationResultsRest,
    onlineEvaluationTestRest,
    evaluatorTestRest,
  )
  .provideMiddlewareContext({
    onlineEvaluationReaderCredential: (request) =>
      credentialPrincipalOfToken(projectCredentialOfRequest(request)),
    guardrailCallCredential: (request) => ({
      principal: principalOfCredential(projectCredentialOfRequest(request)),
    }),
  })
  .withEventing(evaluationProcessingEventing)
  .withEventing(evaluationLifecycleEventing)
  .withEventing(evaluationMicrobatchEventing)
  .withEventing(evaluationBatchEventing)
  .withEventing(evaluationProviderSpendEventing)
  .withEventing(evaluationCorrectionEventing)
  .withMigrations(({ repositories, dependencies }) => [
    defineMigrationStep({
      id: "evaluation:redact-stored-evaluator-errors",
      kind: "data",
      mode: "background",
      description:
        "Replaces API keys and tokens quoted in stored evaluation run errors with [redacted].",
      needsOldWritersGone: true,
      run: ({ checkpoint, dryRun, signal }) =>
        EvaluationStoredErrorRedactionService.create({
          storedErrors: repositories.storedErrors,
          traces: dependencies.traces,
        }).redact({
          dryRun,
          signal,
          resumeFrom: checkpoint.resumeFrom,
          save: (report) => checkpoint.save({ report }),
        }),
    }),
    defineMigrationStep({
      id: "evaluation:store-run-sizes",
      kind: "data",
      mode: "background",
      description:
        "Stores the size of evaluation runs written before sizes were recorded, so storage is metered exactly.",
      needsOldWritersGone: false,
      run: ({ checkpoint, dryRun, signal }) =>
        EvaluationStoredSizeService.create({
          sizes: repositories.storedSizes,
        }).storeEvaluationRunSizes({
          dryRun,
          signal,
          onProgress: (progress) => checkpoint.save({ report: progress }),
        }),
    }),
  ])
  .withTasks(({ repositories, dependencies }) => [
    EvaluationRedactStoredErrorsTask.create({
      redaction: EvaluationStoredErrorRedactionService.create({
        storedErrors: repositories.storedErrors,
        traces: dependencies.traces,
      }),
      projects: dependencies.projects,
    }),
  ])
  .withIdIndexes(EVALUATION_ID_INDEXES, {
    after: ["trace:fill-id-indexes"],
    description:
      "Fills the evaluation run id index from rows older than its view, then turns the lookup on per ClickHouse target.",
  })
  .withIdIndexes(EVALUATION_SECOND_ID_INDEXES, {
    step: "fill-second-id-indexes",
    after: ["evaluation:fill-id-indexes"],
    description:
      "Fills the second id index of evaluation runs (by trace id) from older rows, then marks it ready on each ClickHouse target.",
  });
