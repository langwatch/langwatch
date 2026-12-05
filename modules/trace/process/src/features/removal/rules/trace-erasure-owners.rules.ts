/**
 * Each peer owner's two facts, "rows erased" and "erase failed", which trace folds as that owner's
 * progress or failure (ADR-217 §5, ARCHITECTURE §9.1). Typed over TRACE_ERASURE_OWNERS, so an owner
 * the request waits for cannot be added without the facts that report it.
 */
import {
  ANALYTICS_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  ANALYTICS_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/analytics-contract";
import {
  ANNOTATION_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  ANNOTATION_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/annotation-contract";
import {
  AUTOMATION_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  AUTOMATION_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/automation-contract";
import {
  CODING_AGENT_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  CODING_AGENT_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/coding-agent-contract";
import {
  DATA_RETENTION_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  DATA_RETENTION_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/data-retention-contract";
import {
  GOVERNANCE_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  GOVERNANCE_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/enterprise-governance-contract";
import {
  EVALUATION_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  EVALUATION_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/evaluation-contract";
import {
  EXPERIMENT_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  EXPERIMENT_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/experiment-contract";
import {
  GATEWAY_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  GATEWAY_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/gateway-contract";
import {
  INSTANT_EVAL_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  INSTANT_EVAL_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/instant-eval-contract";
import {
  LOG_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  LOG_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/log-contract";
import {
  SCENARIO_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  SCENARIO_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/scenario-contract";
import type { TraceErasureOwner } from "@langwatch/trace-contract";
import {
  WEBHOOK_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  WEBHOOK_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/webhook-contract";

/** Owners trace reports for itself: its own tables, and Stored Object through its API. */
type DirectTraceErasureOwner = "trace" | "stored-object";
export type PeerTraceErasureOwner = Exclude<TraceErasureOwner, DirectTraceErasureOwner>;

type TraceErasureOwnerFacts = Readonly<{ erased: string; failed: string }>;

export const TRACE_ERASURE_OWNER_FACTS: Readonly<
  Record<PeerTraceErasureOwner, TraceErasureOwnerFacts>
> = {
  evaluation: {
    erased: EVALUATION_TRACE_ROWS_ERASED_EVENT_TYPE,
    failed: EVALUATION_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  },
  "instant-eval": {
    erased: INSTANT_EVAL_TRACE_ROWS_ERASED_EVENT_TYPE,
    failed: INSTANT_EVAL_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  },
  analytics: {
    erased: ANALYTICS_TRACE_ROWS_ERASED_EVENT_TYPE,
    failed: ANALYTICS_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  },
  log: { erased: LOG_TRACE_ROWS_ERASED_EVENT_TYPE, failed: LOG_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE },
  "coding-agent": {
    erased: CODING_AGENT_TRACE_ROWS_ERASED_EVENT_TYPE,
    failed: CODING_AGENT_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  },
  scenario: {
    erased: SCENARIO_TRACE_ROWS_ERASED_EVENT_TYPE,
    failed: SCENARIO_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  },
  governance: {
    erased: GOVERNANCE_TRACE_ROWS_ERASED_EVENT_TYPE,
    failed: GOVERNANCE_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  },
  experiment: {
    erased: EXPERIMENT_TRACE_ROWS_ERASED_EVENT_TYPE,
    failed: EXPERIMENT_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  },
  annotation: {
    erased: ANNOTATION_TRACE_ROWS_ERASED_EVENT_TYPE,
    failed: ANNOTATION_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  },
  "data-retention": {
    erased: DATA_RETENTION_TRACE_ROWS_ERASED_EVENT_TYPE,
    failed: DATA_RETENTION_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  },
  automation: {
    erased: AUTOMATION_TRACE_ROWS_ERASED_EVENT_TYPE,
    failed: AUTOMATION_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  },
  gateway: {
    erased: GATEWAY_TRACE_ROWS_ERASED_EVENT_TYPE,
    failed: GATEWAY_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  },
  webhook: {
    erased: WEBHOOK_TRACE_ROWS_ERASED_EVENT_TYPE,
    failed: WEBHOOK_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  },
};

export function peerTraceErasureOwners(): PeerTraceErasureOwner[] {
  return Object.keys(TRACE_ERASURE_OWNER_FACTS) as PeerTraceErasureOwner[];
}
