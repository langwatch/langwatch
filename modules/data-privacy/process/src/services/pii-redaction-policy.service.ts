/**
 * The privacy DECISIONS one span, log record or metric point is redacted under, separated from
 * the shape being redacted.
 */

import {
  PII_MODEL_MAX_TEXT_CHARACTERS,
  type PiiLevel,
  PLATFORM_DEFAULT_DATA_PRIVACY,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import type { TenantId } from "@langwatch/eventing";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { STRICT_ONLY_PII_ENTITIES } from "@langwatch/redaction";
import {
  compilePolicyPiiExceptions,
  compilePolicySecretPatterns,
  nativePiiEntitiesForPolicy,
} from "@langwatch/redaction/pii";
import type { PIIRedactionLevel } from "@langwatch/trace-contract";

import { NAME_AND_PLACE_ENTITIES, piiModelEntitiesFor } from "../rules/pii-analysis.rules.ts";
import type { DataPrivacyResolutionService } from "./data-privacy-resolution.service.ts";
import type { PiiRedactionModelService } from "./pii-redaction-model.service.ts";

/** The options one PII model pass is made with. */
export type PIICheckOptions = {
  /** Entity names (uppercase) overriding every strict one; a custom level or exceptions use it. */
  entities?: readonly string[];
  /** The tenant the batch belongs to; a batch without one cannot reach the model. */
  projectId?: string;
  /** The record's trace and span, which the model's spend request id is derived from. */
  recordKey?: string;
};

/**
 * Characters of one span, log record or metric point a model pass sends: the first this many are
 * redacted and everything after is replaced by the truncation marker, never stored as it was.
 */
export const DEFAULT_PII_REDACTION_MAX_ATTRIBUTE_LENGTH = PII_MODEL_MAX_TEXT_CHARACTERS;

/** The ops switch that turns the Strict model pass off for every tenant. */
const STRICT_REDACTION_KILL_SWITCH = "ops_pii_strict_redaction_disabled";

/** One text to analyse, and whether its name/place findings are dropped. */
export type PiiAnalysisItem = { text: string; isNameExempt: boolean };

/** The policy a record is redacted under, and its PII level. */
type NativeContext = { policy: ResolvedDataPrivacy; level: PiiLevel };

/**
 * The options for the model pass, or why it does not run: the ops switch is on, or (outside
 * production only) the deployment names no model, which the span marks as incomplete.
 */
type RedactionOptions =
  | { kind: "redact"; options: PIICheckOptions }
  | { kind: "skip_redaction"; reason: "kill_switch" | "not_configured" };

/**
 * Dependencies for OtlpSpanPiiRedactionService that can be injected for testing.
 */
export interface OtlpSpanPiiRedactionServiceDependencies {
  /** The PII model: the one detector a Strict or custom pass has. */
  model: Pick<PiiRedactionModelService, "clear" | "isConfigured">;
  isProduction: boolean;
  nativePolicyEnforced: boolean;
  /** Characters of one record a model pass sends; the rest is replaced by the truncation marker. */
  piiRedactionMaxAttributeLength: number;
  /** Resolves the scoped data-privacy policy for the native passes. */
  dataPrivacy: Pick<DataPrivacyResolutionService, "getResolvedForProject">;
  featureFlags?: FeatureFlagApi;
}

function requestLevelToPiiLevel(level: PIIRedactionLevel): PiiLevel {
  switch (level) {
    case "STRICT":
      return "strict";
    case "DISABLED":
      return "disabled";
    default:
      return "essential";
  }
}

/**
 * The PII level to enforce, reconciling the resolved policy with the optional per-request level
 * carried on the ingestion command.
 */
function reconcilePiiLevel(policyLevel: PiiLevel, requestLevel: PIIRedactionLevel): PiiLevel {
  if (policyLevel !== "essential") {
    return policyLevel;
  }

  return requestLevelToPiiLevel(requestLevel);
}

export class PiiRedactionPolicyService {
  static create(deps: OtlpSpanPiiRedactionServiceDependencies): PiiRedactionPolicyService {
    return new PiiRedactionPolicyService(deps);
  }

  private constructor(private readonly deps: OtlpSpanPiiRedactionServiceDependencies) {}

  /** One model batch; a value spared its names and places stays out when nothing else is asked. */
  async clearBatch(
    items: readonly PiiAnalysisItem[],
    options: PIICheckOptions,
  ): Promise<(string | null)[]> {
    const results: (string | null)[] = items.map(() => null);
    // A spared value has nothing to be scanned for when the call looks only
    // for names and places, so it stays out of the request altogether.
    const isOnlyNamesAndPlaces =
      items.some((item) => item.isNameExempt) &&
      piiModelEntitiesFor(options.entities).every((entity) => NAME_AND_PLACE_ENTITIES.has(entity));
    const indexes = items.flatMap((item, i) =>
      item.isNameExempt && isOnlyNamesAndPlaces ? [] : [i],
    );
    const sent = indexes.flatMap((i) => items[i] ?? []);
    if (sent.length === 0) return results;

    const batchResults = await this.deps.model.clear({
      texts: sent.map((item) => item.text),
      entities: options.entities,
      projectId: options.projectId,
      spareNamesAndPlaces: sent.map((item) => item.isNameExempt),
      recordKey: options.recordKey,
    });
    if (batchResults.length !== sent.length) {
      throw new Error(
        `Incomplete PII batch: got ${batchResults.length} results for ${sent.length} inputs`,
      );
    }
    indexes.forEach((itemIndex, j) => {
      results[itemIndex] = batchResults[j] ?? null;
    });
    return results;
  }

  /**
   * The policy a tenant's record is redacted under, its PII level reconciled with the request's.
   * With enforcement off or no tenant, the request's level over the platform default, secrets
   * off. A policy that cannot be read throws, so the step is retried rather than under-redacted.
   */
  async resolveNativeContext(
    tenantId: TenantId | undefined,
    requestLevel: PIIRedactionLevel,
  ): Promise<NativeContext> {
    if (!this.deps.nativePolicyEnforced || !tenantId) {
      const level = requestLevelToPiiLevel(requestLevel);
      return {
        policy: {
          ...PLATFORM_DEFAULT_DATA_PRIVACY,
          pii: { level, entities: [], exceptPatterns: [] },
          secrets: { enabled: false, customPatterns: [] },
        },
        level,
      };
    }

    const resolved = await this.deps.dataPrivacy.getResolvedForProject({ projectId: tenantId });
    const level = reconcilePiiLevel(resolved.pii.level, requestLevel);

    return {
      policy: {
        ...resolved,
        pii: {
          level,
          entities: resolved.pii.entities,
          exceptPatterns: resolved.pii.exceptPatterns,
        },
      },
      level,
    };
  }

  /**
   * Whether the native pass would change anything for this policy: secrets
   * redaction is on, or there are native essential identifiers to scrub (every
   * essential/strict entity, or the native subset a custom level selected).
   */
  nativePassActive(policy: ResolvedDataPrivacy): boolean {
    if (policy.secrets.enabled) {
      return true;
    }

    const pii = nativePiiEntitiesForPolicy(policy);

    return pii === "all" || (Array.isArray(pii) && pii.length > 0);
  }

  /**
   * The model pass a resolved policy still needs after the native pass: `{}` for strict (every
   * strict entity), `{ entities }` for strict with exceptions or a custom level that selected
   * identifiers only the model detects, or null when the native pass covered everything.
   */
  deriveModelPassAfterNative(policy: ResolvedDataPrivacy): { entities?: readonly string[] } | null {
    if (policy.pii.level === "strict") {
      return policy.pii.exceptPatterns.length > 0 ? { entities: STRICT_ONLY_PII_ENTITIES } : {};
    }

    if (policy.pii.level === "custom") {
      const selected = new Set(policy.pii.entities);
      const entities = STRICT_ONLY_PII_ENTITIES.filter((entity) => selected.has(entity));

      return entities.length > 0 ? { entities } : null;
    }

    return null;
  }

  /**
   * Compile the per-policy patterns once for a whole native pass: the custom
   * secret patterns and the PII do-not-redact exceptions.
   */
  compileNativePatterns(policy: ResolvedDataPrivacy): {
    secrets: readonly RegExp[] | undefined;
    piiExceptions: readonly RegExp[] | undefined;
  } {
    return {
      secrets: policy.secrets.enabled ? compilePolicySecretPatterns(policy) : undefined,
      piiExceptions:
        policy.pii.exceptPatterns.length > 0 ? compilePolicyPiiExceptions(policy) : undefined,
    };
  }

  /**
   * The options for the model pass, or `skip_redaction`: the ops switch is on, or a deployment
   * outside production names no model. In production a missing model fails the pass instead.
   */
  async resolveRedactionOptions({
    entities,
    projectId,
  }: {
    entities?: readonly string[] | undefined;
    projectId?: string | undefined;
  }): Promise<RedactionOptions> {
    const disabled = this.deps.featureFlags
      ? await this.deps.featureFlags.isEnabled(STRICT_REDACTION_KILL_SWITCH, { kind: "system" })
      : false;
    if (disabled) {
      return { kind: "skip_redaction", reason: "kill_switch" };
    }

    if (!this.deps.isProduction && !(await this.deps.model.isConfigured())) {
      return { kind: "skip_redaction", reason: "not_configured" };
    }

    return {
      kind: "redact",
      options: {
        ...(entities && entities.length > 0 ? { entities } : {}),
        ...(projectId ? { projectId } : {}),
      },
    };
  }
}
