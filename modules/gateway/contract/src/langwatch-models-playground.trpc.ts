/** The `langwatchModelsPlayground.*` procedures: one paid run on the Models Playground. */
import { defineTrpcContract } from "@langwatch/module";

import {
  playgroundRunInputSchema,
  playgroundRunResultSchema,
} from "./langwatch-models-playground.ts";

export const langwatchModelsPlaygroundTrpc = defineTrpcContract("langwatchModelsPlayground")
  .mutation("run")
  .withInput(playgroundRunInputSchema)
  .withOutput(playgroundRunResultSchema)
  .build();
