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
import { NAME_AND_PLACE_ENTITIES, presidioEntitiesFor } from "../rules/pii-analysis.rules.ts";
import { asksForNames, locallyMaskedText } from "../rules/pii-local-check.rules.ts";
import { reconcilePiiLevel } from "../rules/pii-redaction-level.rules.ts";
import type { DataPrivacyResolutionService } from "./data-privacy-resolution.service.ts";
import { type PiiAnalysisService, PresidioNotConfiguredError } from "./pii-analysis.service.ts";
import type { PiiReadAroundRedactionService } from "./pii-read-around-redaction.service.ts";
import { PiiCheckStoppedError } from "./pii-redaction-model.service.ts";

/** The options one analysis-service call is made with. */
export type PIICheckOptions = {
  piiRedactionLevel: PIIRedactionLevel;
  enforced?: boolean;
  mainMethod?: "google_dlp" | "presidio";
  /** Analyzer entity names (uppercase) overriding the level defaults; the custom level uses it. */
  entities?: readonly string[];
  /** Do-not-redact exception patterns (raw sources). Only google_dlp reads them. */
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
type RedactionOptions = { kind: "redact"; options: PIICheckOptions } | { kind: "skip_redaction" };

/**
 * Dependencies for OtlpSpanPiiRedactionService that can be injected for testing.
 */
export interface OtlpSpanPiiRedactionServiceDependencies {
  transport: Pick<PiiAnalysisService, "clearGoogleDlp" | "clearPresidio" | "close">;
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

/**
 * One result per text: its masked form, or null where it stays as it was. `mayHoldNames` when only
 * this process checked them, which misses some names.
 */
export type ClearedBatch = Readonly<{ texts: (string | null)[]; mayHoldNames: boolean }>;

/**
 * Default batch PII clearing: uses Presidio batch API, falls back to individual Google DLP calls.
 */
const runGoogleDlpBatch = ({
  transport,
  texts,
  piiRedactionLevel,
  exceptPatterns,
  spareNamesAndPlaces,
}: {
  transport: Pick<PiiAnalysisService, "clearGoogleDlp" | "clearPresidio" | "close">;
  texts: string[];
  piiRedactionLevel: PIIRedactionLevel;
  exceptPatterns?: readonly string[];
  spareNamesAndPlaces?: readonly boolean[];
}): Promise<(string | null)[]> =>
  Promise.all(
    texts.map(async (text, i) => {
      const clearing = await transport.clearGoogleDlp({
        text,
        piiRedactionLevel,
        exceptPatterns,
        spareNamesAndPlaces: spareNamesAndPlaces?.[i] ?? false,
      });
      return clearing.kind === "redacted" ? clearing.text : null;
    }),
  );

const batchClearPII = async ({
  transport,
  texts,
  options,
  spareNamesAndPlaces,
  fields,
  recordKeys,
}: {
  transport: Pick<PiiAnalysisService, "clearGoogleDlp" | "clearPresidio" | "close">;
  texts: string[];
  options: PIICheckOptions;
  spareNamesAndPlaces: readonly boolean[];
  fields?: readonly (string | undefined)[];
  recordKeys?: readonly string[] | undefined;
}): Promise<(string | null)[]> => {
  const {
    piiRedactionLevel,
    mainMethod,
    entities,
    exceptPatterns,
    projectId,
    effectivePiiLevel,
    levelUnresolved,
    recordKey,
  } = options;

  if (mainMethod === "google_dlp") {
    return runGoogleDlpBatch({
      transport,
      texts,
      piiRedactionLevel,
      exceptPatterns,
      spareNamesAndPlaces,
    });
  }

  try {
    return await transport.clearPresidio({
      texts,
      piiRedactionLevel,
      entities,
      projectId,
      effectivePiiLevel,
      levelUnresolved,
      spareNamesAndPlaces,
      fields,
      recordKey,
      recordKeys,
    });
  } catch (error) {
    if (error instanceof PiiCheckStoppedError || error instanceof PresidioNotConfiguredError) {
      throw error;
    }
    // The DLP fallback redacts by level, not by the custom entity subset; the
    // native pass already handled the pattern-based selections. Exceptions and
    // the name flag carry over. A call of several records retries each alone,
    // so only a record Presidio fails on reaches DLP (ADR-207 decision 17).
    if (new Set(recordKeys).size > 1) {
      return clearEachRecord({
        transport,
        texts,
        options,
        spareNamesAndPlaces,
        fields,
        recordKeys,
      });
    }
    return runGoogleDlpBatch({
      transport,
      texts,
      piiRedactionLevel,
      exceptPatterns,
      spareNamesAndPlaces,
    });
  }
};

/** A failed shared call, again per record: Presidio first, DLP for that record's texts only. */
async function clearEachRecord({
  transport,
  texts,
  options,
  spareNamesAndPlaces,
  fields,
  recordKeys = [],
}: {
  transport: Pick<PiiAnalysisService, "clearGoogleDlp" | "clearPresidio" | "close">;
  texts: string[];
  options: PIICheckOptions;
  spareNamesAndPlaces: readonly boolean[];
  fields?: readonly (string | undefined)[] | undefined;
  recordKeys?: readonly string[] | undefined;
}): Promise<(string | null)[]> {
  const results: (string | null)[] = texts.map(() => null);
  for (const recordKey of new Set(recordKeys)) {
    const at = recordKeys.flatMap((key, i) => (key === recordKey ? [i] : []));
    const answered = await batchClearPII({
      transport,
      texts: at.map((i) => texts[i] ?? ""),
      options: { ...options, recordKey },
      spareNamesAndPlaces: at.map((i) => spareNamesAndPlaces[i] ?? false),
      fields: fields ? at.map((i) => fields[i]) : undefined,
    });
    at.forEach((textIndex, j) => {
      results[textIndex] = answered[j] ?? null;
    });
  }
  return results;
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

  private warnedOfLocalCheck = false;

  private constructor(private readonly deps: OtlpSpanPiiRedactionServiceDependencies) {}

  /**
   * One batch, by whichever method the options name: Presidio, or Google DLP when they say so or
   * Presidio fails. A rule that redacts around patterns reaches neither, and a deployment without
   * the model or Presidio checks the texts in this process.
   */
  async clearBatch(
    items: readonly PiiAnalysisItem[],
    options: PIICheckOptions,
  ): Promise<ClearedBatch> {
    try {
      return { texts: await this.clearByService(items, options), mayHoldNames: false };
    } catch (error) {
      if (!(error instanceof PresidioNotConfiguredError)) throw error;
      return this.clearInProcess(items, options);
    }
  }

  private async clearInProcess(
    items: readonly PiiAnalysisItem[],
    options: PIICheckOptions,
  ): Promise<ClearedBatch> {
    const scope = { level: options.piiRedactionLevel, entities: options.entities };
    const hasNativeFloor = options.effectivePiiLevel !== undefined;
    const mayHoldNames = asksForNames(scope);
    if (mayHoldNames) this.warnOfLocalCheck();
    const texts: (string | null)[] = [];
    for (const item of items) {
      const masked = await locallyMaskedText({ item, scope, hasNativeFloor });
      texts.push(masked === item.text ? null : masked);
    }
    return { texts, mayHoldNames };
  }

  /** Said once per process: every such span carries its own mark. */
  private warnOfLocalCheck(): void {
    if (this.warnedOfLocalCheck) return;
    this.warnedOfLocalCheck = true;
    this.logger.warn(
      "a rule hides names and no PII redaction model or Presidio is set up: names are checked in this process, which misses some",
    );
  }

  private async clearByService(
    items: readonly PiiAnalysisItem[],
    options: PIICheckOptions,
  ): Promise<(string | null)[]> {
    if (options.readAround?.mode === "redact") {
      const { readAround, projectId, entities, recordKey } = options;
      if (!this.deps.readAround || projectId === undefined) {
        // Refused, not sent to Presidio: the rule took the project off it.
        throw new Error("Reading around patterns is not set up in this process");
      }
      const { patterns } = readAround;
      return this.deps.readAround.clear({ items, projectId, patterns, entities, recordKey });
    }
    const results: (string | null)[] = items.map(() => null);
    // A spared value has nothing to be scanned for when the call looks only
    // for names and places, so it stays out of the request altogether.
    const isOnlyNamesAndPlaces =
      items.some((item) => item.isNameExempt) &&
      presidioEntitiesFor(options.piiRedactionLevel, options.entities).every((entity) =>
        NAME_AND_PLACE_ENTITIES.has(entity),
      );
    const indexes = items.flatMap((item, i) =>
      item.isNameExempt && isOnlyNamesAndPlaces ? [] : [i],
    );
    const sent = indexes.flatMap((i) => items[i] ?? []);
    if (sent.length === 0) return results;

    const texts = sent.map((item) => withPlainPunctuation(item.text));
    const batchResults = await batchClearPII({
      transport: this.deps.transport,
      texts,
      options,
      spareNamesAndPlaces: sent.map((item) => item.isNameExempt),
      fields: sent.some((item) => item.field !== undefined)
        ? sent.map((item) => item.field)
        : undefined,
      recordKeys: findRecordKeys({ sent, recordKey: options.recordKey }),
    });
    if (batchResults.length !== sent.length) {
      throw new Error(
        `Incomplete PII batch: got ${batchResults.length} results for ${sent.length} inputs`,
      );
    }
    indexes.forEach((itemIndex, j) => {
      const cleared = batchResults[j] ?? null;
      const isUnchanged = cleared === null || cleared === texts[j];
      results[itemIndex] = isUnchanged ? null : withWholeEscapes({ sent: texts[j]!, cleared });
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
   * The analysis-service entities a resolved policy still needs after the native
   * pass. The custom level selects them explicitly; everything else native
   * already covered, so only these are sent out.
   */
  private customLambdaEntities(policy: ResolvedDataPrivacy): string[] {
    const selected = new Set(policy.pii.entities);

    return STRICT_ONLY_PII_ENTITIES.filter((entity) => selected.has(entity));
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
      const entities = this.customLambdaEntities(policy);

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
    if (disabled) {
      return { kind: "skip_redaction" };
    }

    if (piiRedactionLevel === "DISABLED") {
      return { kind: "skip_redaction" };
    }

    return {
      kind: "redact",
      options: {
        piiRedactionLevel,
        enforced: this.deps.isProduction,
        mainMethod: "presidio",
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
