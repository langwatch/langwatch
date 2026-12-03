/**
 * The `traceRemoval` procedures, derived from trace's own contract (ADR-217).
 */

import { createModuleApi, type ContractApiMap } from "@langwatch/api/web";
import type { traceRemovalTrpc } from "@langwatch/trace-contract";

export type TraceRemovalApiMap = ContractApiMap<typeof traceRemovalTrpc>;

export const traceRemovalApi = createModuleApi<TraceRemovalApiMap>();
