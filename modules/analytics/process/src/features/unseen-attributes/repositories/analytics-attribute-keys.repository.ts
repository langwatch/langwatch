import type { Instant } from "@langwatch/time";

import type { AttributeMapKeys } from "../rules/langwatch-ql-attribute-reads.rules.ts";

/** Which attribute keys a project's rows carry, asked of the tables the LangWatchQL views read. */
export abstract class AnalyticsAttributeKeysRepository {
  /**
   * The asked keys some row in `[since, until)` carries, per map. A map with no row there has no
   * entry, and a read past its cap answers none at all: neither can say a key is missing.
   */
  abstract findCarriedKeys(input: {
    projectId: string;
    maps: readonly AttributeMapKeys[];
    since: Instant;
    until: Instant;
  }): Promise<AttributeMapKeys[]>;
}
