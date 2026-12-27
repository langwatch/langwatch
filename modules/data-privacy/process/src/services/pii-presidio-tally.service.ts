/**
 * Counts every redaction batch Presidio reads per UTC day, organization, PII level and reason, in
 * the same usage rows as the model's batches, so staff can see who still depends on it.
 * Spec: modules/data-privacy/specs/pii-redaction-outcome-tally.feature
 */
import { batchCharactersOf } from "../rules/pii-redaction-model.rules.ts";
import type { DataPrivacyProjectScopeService } from "./data-privacy-project-scope.service.ts";
import type { PiiRedactionOutcomeTallyService } from "./pii-redaction-outcome-tally.service.ts";
import { ProjectLookupCacheService } from "./project-lookup-cache.service.ts";

/** A project's organization is read once per minute. */
const ORGANIZATION_TTL_MS = 60_000;

type PresidioTallyDependencies = Readonly<{
  scopes: Pick<DataPrivacyProjectScopeService, "getScopeFacts">;
  outcomes: Pick<PiiRedactionOutcomeTallyService, "record">;
}>;

export class PiiPresidioTallyService {
  static create(deps: PresidioTallyDependencies): PiiPresidioTallyService {
    return new PiiPresidioTallyService(deps);
  }

  readonly #organizations = ProjectLookupCacheService.create<string>({
    ttlMs: ORGANIZATION_TTL_MS,
  });

  private constructor(private readonly deps: PresidioTallyDependencies) {}

  /**
   * Counts one batch as "<level>:<reason>". Never throws: a batch with no project, or whose
   * organization cannot be read, is left out, and `pii_presidio_calls` still counts it.
   */
  async count({
    projectId,
    level,
    reason,
    texts,
  }: {
    projectId: string | undefined;
    /** The effective PII level, or "unresolved" when none was resolved. */
    level: string;
    /** Why the model did not clear the batch. */
    reason: string;
    texts: readonly string[];
  }): Promise<void> {
    if (!projectId) return;
    try {
      const organizationId = await this.#organizations.get(projectId, async () => {
        const facts = await this.deps.scopes.getScopeFacts({ projectId });
        return facts.organizationId;
      });
      this.deps.outcomes.record({
        organizationId,
        use: "presidio",
        outcome: `${level}:${reason}`,
        sizes: { texts: texts.length, characters: batchCharactersOf(texts) },
      });
    } catch {
      // The batch is on the counter; a tally that misses it must not fail the redaction.
    }
  }
}
