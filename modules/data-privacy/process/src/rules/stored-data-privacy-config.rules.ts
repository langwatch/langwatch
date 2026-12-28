/**
 * A stored rule another release wrote, read as far as this one understands it (ADR-278, 15). A
 * part it cannot read takes the stricter reading; one that turns protection off must be whole.
 */
import {
  audienceSchema,
  categorySettingSchema,
  CONTENT_CATEGORIES,
  customAttributeRuleSchema,
  dataPrivacyConfigSchema,
  type Audience,
  type CategorySetting,
  type CustomAttributeRule,
  type DataPrivacyConfig,
} from "@langwatch/data-privacy-contract";

type PiiSetting = NonNullable<DataPrivacyConfig["pii"]>;
type SecretsSetting = NonNullable<DataPrivacyConfig["secrets"]>;
type StoredRecord = Readonly<Record<string, unknown>>;

export function readStoredDataPrivacyConfig(stored: unknown): {
  config: DataPrivacyConfig;
  /** Where the rule holds something this release does not know: setting names, never values. */
  unread: string[];
} {
  const whole = dataPrivacyConfigSchema.safeParse(stored);
  if (whole.success) return { config: whole.data, unread: [] };

  const unread = whole.error.issues.map((issue) =>
    [...issue.path, ...(issue.code === "unrecognized_keys" ? [issue.keys.join("|")] : [])].join(
      ".",
    ),
  );
  // Nothing in it can be told apart, so every part counts as present and unreadable.
  const { categories, pii, secrets, customAttributes } = isRecord(stored)
    ? stored
    : { categories: null, pii: null, secrets: null, customAttributes: null };

  return {
    config: {
      ...(categories === undefined ? {} : { categories: readCategories(categories) }),
      ...(pii === undefined ? {} : { pii: readPii(pii) }),
      ...(secrets === undefined ? {} : { secrets: readSecrets(secrets) }),
      ...(Array.isArray(customAttributes)
        ? { customAttributes: customAttributes.flatMap(readCustomAttribute) }
        : {}),
    },
    unread,
  };
}

function readCategories(stored: unknown): NonNullable<DataPrivacyConfig["categories"]> {
  return Object.fromEntries(
    CONTENT_CATEGORIES.flatMap((category) => {
      const setting = isRecord(stored) ? stored[category] : null;
      return setting === undefined ? [] : [[category, readCategory(setting)]];
    }),
  );
}

/** Content shown under a condition we cannot read is hidden; an unknown handling drops it. */
function readCategory(stored: unknown): CategorySetting {
  const whole = categorySettingSchema.safeParse(stored);
  if (whole.success) return whole.data;
  const { disposition, audience } = isRecord(stored) ? stored : {};
  if (disposition !== "capture" && disposition !== "restrict") return { disposition: "drop" };
  return { disposition: "restrict", audience: readAudience(audience) };
}

function readCustomAttribute(stored: unknown): CustomAttributeRule[] {
  const whole = customAttributeRuleSchema.safeParse(stored);
  if (whole.success) return [whole.data];
  const { pattern, disposition, audience } = isRecord(stored) ? stored : {};
  if (typeof pattern !== "string" || pattern.trim() === "") return [];
  return disposition === "restrict"
    ? [{ pattern: pattern.trim(), disposition, audience: readAudience(audience) }]
    : [{ pattern: pattern.trim(), disposition: "drop" }];
}

/** The readers we know by name; an audience read in part never opens the content to all members. */
function readAudience(stored: unknown): Audience {
  let audience: Audience = {};
  for (const [reader, value] of Object.entries(isRecord(stored) ? stored : {})) {
    if (reader === "allMembers") continue;
    const known = audienceSchema.safeParse({ [reader]: value });
    if (known.success) audience = { ...audience, ...known.data };
  }
  return audience;
}

/** Every option narrows what is redacted, so leaving one out redacts more. */
function readPii(stored: unknown): PiiSetting {
  const whole = parsePii(stored);
  if (whole) return whole;
  const { level, entities, ...options } = isRecord(stored) ? stored : {};
  const known =
    level === "disabled"
      ? undefined
      : parsePii(level === "custom" ? { level, entities } : { level });
  let pii: PiiSetting = known ?? { level: "strict" };
  for (const [option, value] of Object.entries(options)) {
    pii = parsePii({ ...pii, [option]: value }) ?? pii;
  }
  return pii;
}

function parsePii(pii: unknown): PiiSetting | undefined {
  return dataPrivacyConfigSchema.safeParse({ pii }).data?.pii;
}

function readSecrets(stored: unknown): SecretsSetting {
  const whole = dataPrivacyConfigSchema.safeParse({ secrets: stored }).data?.secrets;
  if (whole) return whole;
  const { customPatterns } = isRecord(stored) ? stored : {};
  if (!Array.isArray(customPatterns)) return { enabled: true };
  return {
    enabled: true,
    customPatterns: customPatterns.filter((pattern) => typeof pattern === "string"),
  };
}

function isRecord(value: unknown): value is StoredRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
