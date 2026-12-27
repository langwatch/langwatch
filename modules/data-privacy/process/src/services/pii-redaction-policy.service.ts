/**
 * The privacy DECISIONS one span, log record or metric point is redacted under, separated from
 * the shape being redacted.
 */

import {
  PII_MODEL_MAX_TEXT_CHARACTERS,
  type PiiReadAround,
  type PiiLevel,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import type { TenantId } from "@langwatch/eventing";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createLogger } from "@langwatch/observability";
import { STRICT_ONLY_PII_ENTITIES } from "@langwatch/redaction";
import {
  compilePolicyPiiExceptions,
  compilePolicySecretPatterns,
  nativePiiEntitiesForPolicy,
} from "@langwatch/redaction/pii";
import type { PIIRedactionLevel } from "@langwatch/trace-contract";

import { withPlainPunctuation, withWholeEscapes } from "../rules/json-analysis-text.rules.ts";
import { NAME_AND_PLACE_ENTITIES, piiEntitiesFor } from "../rules/pii-analysis.rules.ts";
import { asksForNames } from "../rules/pii-local-check.rules.ts";
import { reconcilePiiLevel } from "../rules/pii-redaction-level.rules.ts";
import type { DataPrivacyResolutionService } from "./data-privacy-resolution.service.ts";
import { type ClearedBatch, PiiLocalCheckService } from "./pii-local-check.service.ts";
import type { PiiReadAroundRedactionService } from "./pii-read-around-redaction.service.ts";
import type { PiiRedactionModelService } from "./pii-redaction-model.service.ts";

/** The options one analysis-service call is made with. */
export type PIICheckOptions = {
  piiRedactionLevel: PIIRedactionLevel;
  /** Analyzer entity names (uppercase) overriding the level defaults; the custom level uses it. */
  entities?: readonly string[];
  /** Do-not-redact exception patterns (raw sources); only the check in this process reads them. */
  exceptPatterns?: readonly string[];
  /** The tenant the batch belongs to, when the path has one. */
  projectId?: string;
  /**
   * The level in force: the resolved policy's level, or under an essential policy the
   * request's own level. Absent when no policy was resolved. Only strict reaches the model.
   */
  effectivePiiLevel?: PiiLevel;
  /** Set when the tenant's policy could not be resolved, so the model can count the batch. */
  levelUnresolved?: true | undefined;
  /** The record's trace and span, which the model's spend request id is derived from. */
  recordKey?: string;
  /** The Strict rule's patterns: `redact` replaces the analysis, `count` runs beside it. */
  readAround?: PiiReadAround;
};

/**
 * Characters of one span, log record or metric point a Strict pass sends: the first this many are
 * redacted and everything after is replaced by the truncation marker, never stored as it was.
 */
export const DEFAULT_PII_REDACTION_MAX_ATTRIBUTE_LENGTH = PII_MODEL_MAX_TEXT_CHARACTERS;

/**
 * One text to analyse, whether its name/place findings are dropped, its record's key, and the
 * listed field's key when the text is that field's whole value under a field rule.
 */
export type PiiAnalysisItem = {
  text: string;
  isNameExempt: boolean;
  recordKey?: string;
  field?: string | undefined;
};

/** The tenant's native-redaction context, or the analysis-service path when none applies. */
type NativeContext =
  | { kind: "native"; policy: ResolvedDataPrivacy; level: PiiLevel }
  | {
      kind: "analysis";
      levelUnresolved?: true | undefined;
      /** Whether check-digit-valid national IDs are masked first, the policy being unread. */
      nationalIdFloor?: true | undefined;
    };

/** The options for one analysis-service call, or the reason nothing is sent. */
type RedactionOptions =
  | { kind: "redact"; options: PIICheckOptions }
  /** `leavesNames`: names were asked for, and nothing looked for them. */
  | { kind: "skip_redaction"; leavesNames: boolean };

/**
 * Dependencies for OtlpSpanPiiRedactionService that can be injected for testing.
 */
export interface OtlpSpanPiiRedactionServiceDependencies {
  /** Answers a routed batch, or null, which leaves it to the check in this process. */
  model: Pick<PiiRedactionModelService, "findClearing">;
  isProduction: boolean;
  nativePolicyEnforced: boolean;
  /** Characters of one record a Strict pass sends; the truncation marker replaces the rest. */
  piiRedactionMaxAttributeLength: number;
  /**
   * Resolves the scoped data-privacy policy for the native passes. Optional and
   * lazily defaulted to the process-wide service, so callers that never pass a
   * tenant (and most tests) don't need to provide it.
   */
  dataPrivacy: Pick<DataPrivacyResolutionService, "getResolvedForProject">;
  featureFlags?: FeatureFlagApi;
  /** Reads around a rule's patterns; without it a batch under such a rule is refused. */
  readAround?: Pick<PiiReadAroundRedactionService, "clear" | "count">;
}

/** Each text's record key when a call holds texts of several records; none for one record. */
function findRecordKeys({
  sent,
  recordKey,
}: {
  sent: readonly PiiAnalysisItem[];
  recordKey: string | undefined;
}): string[] {
  if (recordKey !== undefined) return [];
  if (sent.some((item) => item.recordKey === undefined)) return [];
  return sent.map((item) => item.recordKey ?? "");
}

export class PiiRedactionPolicyService {
  static create(deps: OtlpSpanPiiRedactionServiceDependencies): PiiRedactionPolicyService {
    return new PiiRedactionPolicyService(deps);
  }

  private readonly logger = createLogger("langwatch:trace-processing:span-pii-redaction-service");

  private readonly localCheck = PiiLocalCheckService.create();

  private constructor(private readonly deps: OtlpSpanPiiRedactionServiceDependencies) {}

  /**
   * One batch: around the rule's patterns where it names them, else on the PII redaction model.
   * What the model does not answer, for whatever reason, is checked in this process.
   */
  async clearBatch(
    items: readonly PiiAnalysisItem[],
    options: PIICheckOptions,
  ): Promise<ClearedBatch> {
    if (options.readAround?.mode === "redact") {
      return { texts: await this.clearAroundPatterns(items, options), mayHoldNames: false };
    }
    const texts = await this.clearOnModel(items, options).catch((error: unknown) => {
      this.logger.error(
        { error, projectId: options.projectId },
        "PII redaction model call failed unexpectedly; checking the texts in this process",
      );
      return null;
    });
    return texts ? { texts, mayHoldNames: false } : this.localCheck.clear({ items, options });
  }

  private async clearAroundPatterns(
    items: readonly PiiAnalysisItem[],
    { readAround, projectId, entities, recordKey }: PIICheckOptions,
  ): Promise<(string | null)[]> {
    if (!this.deps.readAround || !readAround || projectId === undefined) {
      throw new Error("Reading around patterns is not set up in this process");
    }
    const { patterns } = readAround;
    return this.deps.readAround.clear({ items, projectId, patterns, entities, recordKey });
  }

  /** The model's clearing of a batch, or null when the model did not answer it. */
  private async clearOnModel(
    items: readonly PiiAnalysisItem[],
    options: PIICheckOptions,
  ): Promise<(string | null)[] | null> {
    const results: (string | null)[] = items.map(() => null);
    // A spared value has nothing to be scanned for when the call looks only
    // for names and places, so it stays out of the request altogether.
    const isOnlyNamesAndPlaces =
      items.some((item) => item.isNameExempt) &&
      piiEntitiesFor(options.piiRedactionLevel, options.entities).every((entity) =>
        NAME_AND_PLACE_ENTITIES.has(entity),
      );
    const indexes = items.flatMap((item, i) =>
      item.isNameExempt && isOnlyNamesAndPlaces ? [] : [i],
    );
    const sent = indexes.flatMap((i) => items[i] ?? []);
    if (sent.length === 0) return results;

    const texts = sent.map((item) => withPlainPunctuation(item.text));
    const cleared = await this.deps.model.findClearing({
      texts,
      piiRedactionLevel: options.piiRedactionLevel,
      entities: options.entities,
      projectId: options.projectId,
      effectivePiiLevel: options.effectivePiiLevel,
      levelUnresolved: options.levelUnresolved,
      spareNamesAndPlaces: sent.map((item) => item.isNameExempt),
      fields: sent.some((item) => item.field !== undefined)
        ? sent.map((item) => item.field)
        : undefined,
      recordKey: options.recordKey,
      recordKeys: findRecordKeys({ sent, recordKey: options.recordKey }),
    });
    if (!cleared) return null;
    if (cleared.length !== sent.length) {
      throw new Error(
        `Incomplete PII batch: got ${cleared.length} results for ${sent.length} inputs`,
      );
    }
    indexes.forEach((itemIndex, j) => {
      const text = cleared[j] ?? null;
      const isUnchanged = text === null || text === texts[j];
      results[itemIndex] = isUnchanged
        ? null
        : withWholeEscapes({ sent: texts[j]!, cleared: text });
    });
    return results;
  }

  /** Counts what a rule in count mode would read of these texts; their redaction is unchanged. */
  countAroundPatterns(items: readonly PiiAnalysisItem[], options: PIICheckOptions): void {
    const { readAround, projectId } = options;
    if (readAround?.mode !== "count" || projectId === undefined || items.length === 0) return;
    this.deps.readAround?.count({ items, projectId, patterns: readAround.patterns });
  }

  /**
   * Resolve the native-redaction context for a tenant: the effective policy (PII level
   * reconciled with the per-request level) and that level.
   */
  async resolveNativeContext(
    tenantId: TenantId | undefined,
    requestLevel: PIIRedactionLevel,
  ): Promise<NativeContext> {
    if (!this.deps.nativePolicyEnforced || !tenantId) {
      return { kind: "analysis" };
    }

    let resolved: ResolvedDataPrivacy;
    try {
      resolved = await this.deps.dataPrivacy.getResolvedForProject({ projectId: tenantId });
    } catch (error) {
      this.logger.warn(
        { error, tenantId },
        "Data-privacy resolution failed; falling back to the analysis-service PII path",
      );

      return {
        kind: "analysis",
        levelUnresolved: true,
        nationalIdFloor: requestLevel === "DISABLED" ? undefined : true,
      };
    }

    const level = reconcilePiiLevel({
      policyLevel: resolved.pii.level,
      requestLevel,
    });

    return {
      kind: "native",
      policy: { ...resolved, pii: { ...resolved.pii, level } },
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
   * The analysis-service call a resolved policy still needs after the native pass: `{}` for
   * strict (its default entity list), `{ entities }` for a custom level that selected
   * analysis-service identifiers, or null to skip it.
   */
  deriveLambdaAfterNative(policy: ResolvedDataPrivacy): {
    entities?: readonly string[];
    exceptPatterns?: readonly string[];
    readAround?: PiiReadAround;
  } | null {
    const exceptPatterns =
      policy.pii.exceptPatterns.length > 0 ? policy.pii.exceptPatterns : undefined;
    if (policy.pii.level === "strict") {
      return {
        ...(exceptPatterns ? { entities: STRICT_ONLY_PII_ENTITIES, exceptPatterns } : {}),
        ...(policy.pii.readAround ? { readAround: policy.pii.readAround } : {}),
      };
    }

    if (policy.pii.level === "custom") {
      // The native pass covered every other one the rule selects.
      const selected = new Set(policy.pii.entities);
      const entities = STRICT_ONLY_PII_ENTITIES.filter((entity) => selected.has(entity));

      return entities.length > 0 ? { entities, exceptPatterns } : null;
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

  /** The options for the redaction call, or `skip_redaction` (disabled, or the kill switch). */
  async resolveRedactionOptions({
    piiRedactionLevel,
    entities,
    exceptPatterns,
    projectId,
    effectivePiiLevel,
    levelUnresolved,
    readAround,
  }: {
    piiRedactionLevel: PIIRedactionLevel;
    readAround?: PiiReadAround | undefined;
    entities?: readonly string[] | undefined;
    exceptPatterns?: readonly string[] | undefined;
    projectId?: string | undefined;
    effectivePiiLevel?: PiiLevel | undefined;
    levelUnresolved?: true | undefined;
  }): Promise<RedactionOptions> {
    const disabled = this.deps.featureFlags
      ? await this.deps.featureFlags.isEnabled("ops_pii_strict_redaction_disabled", {
          kind: "system",
        })
      : false;
    if (piiRedactionLevel === "DISABLED") return { kind: "skip_redaction", leavesNames: false };
    if (disabled) {
      const leavesNames = asksForNames({ level: piiRedactionLevel, entities });
      return { kind: "skip_redaction", leavesNames };
    }

    return {
      kind: "redact",
      options: {
        piiRedactionLevel,
        ...(entities && entities.length > 0 ? { entities } : {}),
        ...(exceptPatterns && exceptPatterns.length > 0 ? { exceptPatterns } : {}),
        ...(projectId ? { projectId } : {}),
        ...(effectivePiiLevel ? { effectivePiiLevel } : {}),
        ...(levelUnresolved ? { levelUnresolved } : {}),
        ...(readAround ? { readAround } : {}),
      },
    };
  }
}
