/** The hooks Gateway's own contract generates, and what each procedure takes and answers. */

import {
  type ContractApiMap,
  createModuleApi,
  type ModuleApi,
  type OutputsFromMap,
} from "@langwatch/api/web";
import type {
  gatewayA2aTargetTrpc,
  gatewayBudgetTrpc,
  gatewayCacheRuleTrpc,
  gatewayGuardrailTrpc,
  gatewaySpendEventTrpc,
  gatewayUsageTrpc,
  langwatchModelsPlaygroundTrpc,
  virtualKeyTrpc,
} from "@langwatch/gateway-contract";

type GatewayApiMap = ContractApiMap<typeof gatewayA2aTargetTrpc> &
  ContractApiMap<typeof gatewayBudgetTrpc> &
  ContractApiMap<typeof gatewayCacheRuleTrpc> &
  ContractApiMap<typeof gatewayGuardrailTrpc> &
  ContractApiMap<typeof gatewaySpendEventTrpc> &
  ContractApiMap<typeof gatewayUsageTrpc> &
  ContractApiMap<typeof langwatchModelsPlaygroundTrpc> &
  ContractApiMap<typeof virtualKeyTrpc>;

export const gatewayClient: ModuleApi<GatewayApiMap> = createModuleApi<GatewayApiMap>();

type InputsOf<TNode> = TNode extends { query: { input: infer TIn } }
  ? TIn
  : TNode extends { mutation: { input: infer TIn } }
    ? TIn
    : TNode extends { subscription: { input: infer TIn } }
      ? TIn
      : { [K in keyof TNode]: InputsOf<TNode[K]> };

/** What each procedure takes, as the browser sends it. */
export type GatewayInputs = { [K in keyof GatewayApiMap]: InputsOf<GatewayApiMap[K]> };

/** What each procedure answers, as the browser receives it. */
export type GatewayOutputs = OutputsFromMap<GatewayApiMap>;
