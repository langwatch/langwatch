import { projectRequestContextOf } from "@langwatch/api/rest";
import type { EvaluatorApi, EvaluatorServerConfig } from "@langwatch/evaluator-contract";
import { defineProcessModule, type PublishedProcessModule } from "@langwatch/process";
import { defineMigrationStep } from "@langwatch/upgrade/step";

import { EvaluatorModule } from "./app/evaluator.app.ts";
import { evaluatorChannels } from "./channels/evaluator-channels.registry.ts";
import { evaluatorLifecycleEventing } from "./eventing/evaluator-lifecycle.pipeline.ts";
import { evaluatorWorkflowArchiveCascadeEventing } from "./eventing/evaluator-workflow-archive-cascade.pipeline.ts";
import { evaluatorRepositories } from "./repositories/evaluator-repositories.registry.ts";
import { EvaluatorVersionService } from "./services/evaluator-version.service.ts";
import { EvaluatorWorkflowVersionService } from "./services/evaluator-workflow-version.service.ts";
import { createEvaluatorRest } from "./transport/evaluator.rest.ts";
import { evaluatorTrpcTransport } from "./transport/evaluator.trpc.ts";

export const evaluatorProcessModule: PublishedProcessModule<
  "evaluator",
  EvaluatorApi,
  EvaluatorServerConfig
> = defineProcessModule("evaluator")
  .withRepositories(evaluatorRepositories)
  .withChannels(evaluatorChannels)
  .withApi(EvaluatorModule)
  .withTransports(createEvaluatorRest(), evaluatorTrpcTransport)
  .provideMiddlewareContext({ projectRequestContext: projectRequestContextOf })
  .withEventing(evaluatorLifecycleEventing)
  .withEventing(evaluatorWorkflowArchiveCascadeEventing)
  .withMigrations(({ app, dependencies, repositories }) => [
    defineMigrationStep({
      id: "evaluator:backfill-versions",
      kind: "data",
      mode: "background",
      description:
        "Records version 1 of every evaluator written before versions existed, with its creator from the audit log.",
      needsOldWritersGone: true,
      run: async ({ checkpoint, dryRun, signal }) => {
        const resumed = checkpoint.resumeFrom?.afterId;
        return EvaluatorVersionService.create({
          repository: repositories.evaluators,
          users: dependencies.users,
          permissions: dependencies.permissions,
          auditLog: dependencies.auditLog,
        }).backfill({
          dryRun,
          signal,
          afterId: typeof resumed === "string" ? resumed : null,
          onPage: (report) => checkpoint.save({ report }),
        });
      },
    }),
    // Its id stays registered; workflow evaluators follow the latest version (ADR-269).
    defineMigrationStep({
      id: "evaluator:pin-workflow-versions",
      kind: "data",
      mode: "background",
      description:
        "Retired: workflow evaluators follow the latest published workflow version, so nothing is pinned.",
      after: ["evaluator:backfill-versions"],
      run: async () => ({ retired: true }),
    }),
    defineMigrationStep({
      id: "evaluator:unpin-automatic-workflow-versions",
      kind: "data",
      mode: "background",
      description:
        "Lets workflow evaluators follow the latest published workflow version again, keeping the ones someone pinned in the editor.",
      // An old image still pins at create; the pass runs once none serves.
      needsOldWritersGone: true,
      after: ["evaluator:backfill-versions", "evaluator:pin-workflow-versions"],
      run: async ({ checkpoint, dryRun, signal }) => {
        const resumed = checkpoint.resumeFrom?.afterId;
        return EvaluatorWorkflowVersionService.create({
          repository: repositories.evaluators,
          workflows: dependencies.workflows,
        }).unpinAutomatic({
          dryRun,
          signal,
          afterId: typeof resumed === "string" ? resumed : null,
          onPage: (report) => checkpoint.save({ report }),
        });
      },
    }),
    // Every organization moves by itself; on Cloud a project waits while its editor flag is off.
    defineMigrationStep({
      id: "evaluator:move-to-engines",
      kind: "tenant",
      mode: "background",
      tenants: "organization",
      title: "Evaluators move to LangWatch engines",
      description:
        "Moves LLM judges and PII detection evaluators onto LangWatch's own engines, and turns the retired checks, such as language detection, BLEU, ROUGE, off topic and Azure Content Safety, into a judge. Each gets one new version, and the latest version's labels move to it.",
      // An older image leaves out what a moved BLEU or ROUGE check compares with, and can save a
      // retired id again after the pass.
      needsOldWritersGone: true,
      requiresOperatorConfirmation: false,
      runsAutomaticallyOnSelfHosted: true,
      enrolledAutomatically: true,
      // An evaluator waiting on a licence, model or release settles its organization (ADR-274).
      migratedIsSteady: true,
      reopensForNewProject: true,
      migrateTenant: (args) => app.moveOrganizationToEngines(args),
    }),
  ]);
