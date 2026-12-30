import type {
  InstantEvalJudgeApi,
  InstantEvalJudgeServerConfig,
} from "@langwatch/instant-eval-judge-contract";
import { defineProcessModule, type PublishedProcessModule } from "@langwatch/process";

import { InstantEvalJudgeModule } from "./app/instant-eval-judge.app.ts";
import { instantEvalJudgeChannels } from "./channels/instant-eval-judge-channels.registry.ts";
import { instantEvalJudgeFactsEventing } from "./eventing/instant-eval-judge-facts.pipeline.ts";
import { instantEvalJudgeOwnModelSpendEventing } from "./eventing/instant-eval-judge-own-model-spend.pipeline.ts";
import { instantEvalJudgeSpendEventing } from "./eventing/instant-eval-judge-spend.pipeline.ts";
import { instantEvalJudgeRepositories } from "./repositories/instant-eval-judge-repositories.registry.ts";

export const instantEvalJudgeProcessModule: PublishedProcessModule<
  "instant-eval-judge",
  InstantEvalJudgeApi,
  InstantEvalJudgeServerConfig
> = defineProcessModule("instant-eval-judge")
  .withRepositories(instantEvalJudgeRepositories)
  .withChannels(instantEvalJudgeChannels)
  .withApi(InstantEvalJudgeModule)
  .withEventing(instantEvalJudgeFactsEventing)
  .withEventing(instantEvalJudgeSpendEventing)
  .withEventing(instantEvalJudgeOwnModelSpendEventing);
