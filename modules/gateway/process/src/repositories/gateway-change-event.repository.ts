import type { GatewayPersistenceTransaction } from "./gateway-transaction.repository.ts";

export type GatewayChangeEventKind =
  | "A2A_TARGET_CREATED"
  | "A2A_TARGET_UPDATED"
  | "A2A_TARGET_DELETED"
  | "BUDGET_CREATED"
  | "BUDGET_UPDATED"
  | "BUDGET_DELETED"
  | "CACHE_RULE_CREATED"
  | "CACHE_RULE_UPDATED"
  | "CACHE_RULE_DELETED"
  | "MODEL_PROVIDER_UPDATED"
  | "ROUTING_POLICY_DELETED"
  | "ROUTING_POLICY_UPDATED"
  | "VK_CONFIG_UPDATED"
  | "VK_CREATED"
  | "VK_DISABLED"
  | "VK_ENABLED"
  | "VK_REVOKED"
  | "VK_ROTATED";

export type GatewayChangeEvent = {
  revision: bigint;
  kind: GatewayChangeEventKind;
  virtualKeyId: string | null;
  budgetId: string | null;
  modelProviderId: string | null;
  projectId: string | null;
};

export type AppendGatewayChangeEventInput = {
  organizationId: string;
  projectId?: string | null;
  kind: GatewayChangeEventKind;
  virtualKeyId?: string | null;
  budgetId?: string | null;
  modelProviderId?: string | null;
  payload?: unknown;
};

/** One committed revision of the feed, as the cross-organization scan sees it. */
export type GatewayChangeHead = { organizationId: string; revision: bigint };

/** Durable revision feed consumed by the Gateway configuration long-poll. */
export interface GatewayChangeEventsRepository {
  append(
    input: AppendGatewayChangeEventInput,
    transaction?: GatewayPersistenceTransaction,
  ): Promise<{ revision: bigint }>;
  since(
    organizationId: string,
    since: bigint,
    limit?: number,
  ): Promise<{ currentRevision: bigint; events: GatewayChangeEvent[] }>;
  currentRevision(organizationId: string): Promise<bigint>;
  /** The newest revision across every organization; 0 when the feed is empty. */
  latestRevision(): Promise<bigint>;
  /** Revisions past `after` across every organization, oldest first: a wake hint, not the feed. */
  headsAfter(input: { after: bigint; limit: number }): Promise<GatewayChangeHead[]>;
}
