/** The hooks Instant Eval's own contract generates, for the browsers of other modules. */

import {
  type ContractApiMap,
  createModuleApi,
  type ModuleApi,
  type OutputsFromMap,
} from "@langwatch/api/web";
import type { instantEvalTrpc } from "@langwatch/instant-eval-contract";

type InstantEvalApiMap = ContractApiMap<typeof instantEvalTrpc>;

export const instantEvalClient: ModuleApi<InstantEvalApiMap> = createModuleApi<InstantEvalApiMap>();

/** What each procedure answers, as the browser receives it. */
export type InstantEvalOutputs = OutputsFromMap<InstantEvalApiMap>;
