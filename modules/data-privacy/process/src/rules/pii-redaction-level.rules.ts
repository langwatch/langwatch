import type {
  DataPrivacyConfig,
  DataPrivacyPiiRedactionLevel,
  PiiLevel,
} from "@langwatch/data-privacy-contract";
import type { PIIRedactionLevel } from "@langwatch/trace-contract";

const SCOPED_LEVEL: Readonly<Record<DataPrivacyPiiRedactionLevel, PiiLevel>> = {
  STRICT: "strict",
  ESSENTIAL: "essential",
  DISABLED: "disabled",
};

/** The public name of a scoped level; `custom` redacts a chosen entity list, so reads STRICT. */
export function publicPiiRedactionLevel(level: PiiLevel): DataPrivacyPiiRedactionLevel {
  if (level === "disabled") return "DISABLED";
  if (level === "essential") return "ESSENTIAL";

  return "STRICT";
}

/**
 * The rule with its PII level replaced and every other field kept. The entity list
 * belongs to `custom` only, exception patterns mean nothing when nothing is redacted, and
 * the model field rule and patterns mean nothing below strict.
 */
export function withPiiRedactionLevel({
  config,
  level,
}: {
  config: DataPrivacyConfig | undefined;
  level: DataPrivacyPiiRedactionLevel;
}): DataPrivacyConfig {
  const exceptPatterns = config?.pii?.exceptPatterns;
  const keepsExceptions = level !== "DISABLED" && exceptPatterns !== undefined;
  const fields = config?.pii?.fields;
  const skipCategories = config?.pii?.skipCategories;
  const readAround = config?.pii?.readAround;
  const keepsModelScope = level === "STRICT";

  return {
    ...config,
    pii: {
      level: SCOPED_LEVEL[level],
      ...(keepsExceptions && { exceptPatterns }),
      ...(keepsModelScope && fields && { fields }),
      ...(keepsModelScope && skipCategories && { skipCategories }),
      ...(keepsModelScope && readAround && { readAround }),
    },
  };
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
export function reconcilePiiLevel({
  policyLevel,
  requestLevel,
}: {
  policyLevel: PiiLevel;
  requestLevel: PIIRedactionLevel;
}): PiiLevel {
  return policyLevel === "essential" ? requestLevelToPiiLevel(requestLevel) : policyLevel;
}
