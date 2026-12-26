/** One count against an organisation's LangWatch models request limit. */
export type GatewayModelsOrgLimitDecision = Readonly<{ allowed: boolean }>;

/**
 * Fixed-window counters for LangWatch models runs the app makes itself (the Playground), one
 * window per organisation, so a run answers to the request limit an API call does (ADR-276 d8).
 */
export abstract class GatewayModelsOrgLimitRepository {
  /** Counts one run against the organisation's window; throws when the store cannot answer. */
  abstract count(input: {
    organizationId: string;
    requests: number;
    seconds: number;
  }): Promise<GatewayModelsOrgLimitDecision>;
}
