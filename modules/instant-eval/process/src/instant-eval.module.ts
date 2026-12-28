import { credentialPrincipalOfToken, projectCredentialOfRequest } from "@langwatch/api/rest";
import type { InstantEvalApi, InstantEvalServerConfig } from "@langwatch/instant-eval-contract";
import { defineProcessModule, type PublishedProcessModule } from "@langwatch/process";
import { defineMigrationStep } from "@langwatch/upgrade/step";

import { InstantEvalModule } from "./app/instant-eval.app.ts";
import { instantEvalChannels } from "./channels/instant-eval-channels.registry.ts";
import { instantEvalEventing } from "./eventing/instant-eval-processing.pipeline.ts";
import { instantEvalTraceErasureEventing } from "./eventing/instant-eval-trace-erasure.pipeline.ts";
import { instantEvalRepositories } from "./repositories/instant-eval-repositories.registry.ts";
import { EvalResultsFillService } from "./services/eval-results-fill.service.ts";
import { InstantEvalJudgeSpendBackfillService } from "./services/instant-eval-judge-spend-backfill.service.ts";
import { instantEvalRest } from "./transport/instant-eval.rest.ts";
import { instantEvalTrpcTransport } from "./transport/instant-eval.trpc.ts";

export const instantEvalProcessModule: PublishedProcessModule<
  "instant-eval",
  InstantEvalApi,
  InstantEvalServerConfig
> = defineProcessModule("instant-eval")
  .withRepositories(instantEvalRepositories)
  .withChannels(instantEvalChannels)
  .withApi(InstantEvalModule)
  .withTransports(instantEvalRest, instantEvalTrpcTransport)
  // Every route of the family runs the statement as the KEY's own cut of the
  // project's content, so the door resolves the credential once and the
  // handlers never reach for it.
  .provideMiddlewareContext({
    instantEvalRestCredential: (request) =>
      credentialPrincipalOfToken(projectCredentialOfRequest(request)),
  })
  .withEventing(instantEvalEventing)
  .withEventing(instantEvalTraceErasureEventing)
  // Background: the results copy, then the spend copy after old writers and billing catch-up.
  .withMigrations(({ app, dependencies, repositories }) => [
    defineMigrationStep({
      id: "instant-eval:fill-eval-results-by-question",
      kind: "data",
      mode: "background",
      description:
        "Copies the Instant Evals results kept before this release into the table recall reads, so no text already judged is judged or billed again.",
      // An old worker still erasing traces deletes from eval_results alone; the sweep follows it.
      needsOldWritersGone: true,
      run: ({ checkpoint, dryRun, signal }) =>
        EvalResultsFillService.create({ copies: repositories.evalResultsFill }).fill({
          dryRun,
          signal,
          resumeFrom: checkpoint.resumeFrom,
          onProgress: (progress) => checkpoint.save({ report: progress }),
        }),
    }),
    defineMigrationStep({
      id: "instant-eval:copy-judge-spend",
      kind: "data",
      mode: "background",
      description:
        "Copies each organisation's confirmed Instant Evals ledger spend into the judge's own spend, once per request.",
      needsOldWritersGone: true,
      after: ["billing:record-usage-billing-catch-up"],
      run: async ({ checkpoint, dryRun, signal }) => {
        const resumed = checkpoint.resumeFrom?.afterOrganizationId;
        const backfill = InstantEvalJudgeSpendBackfillService.create({
          peers: {
            organizations: dependencies.organizations,
            copy: (input) => app.copyLedgerSpendToJudge(input),
          },
        });
        const report = await backfill.backfill({
          after: typeof resumed === "string" ? resumed : undefined,
          dryRun,
          signal,
          onPage: (page) => checkpoint.save({ report: page }),
        });
        return { ...report, dryRun };
      },
    }),
  ]);
