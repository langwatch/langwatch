import {
  type Audience,
  CONTENT_CATEGORIES,
  type ContentCategory,
  type CustomAttributeDisposition,
  type DataPrivacyConfig,
  type Disposition,
  namedApiKeyIds,
  type PiiLevel,
  type PiiReadAround,
  PLATFORM_DEFAULT_DATA_PRIVACY,
  type ResolvedAudience,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";

/**
 * Pure form-state to config translation; only explicit values land in the
 * config, "inherit" choices omit fields to cascade through scopes.
 */

export type CategoryChoice = "inherit" | Disposition;
export type PiiChoice = "inherit" | PiiLevel;
export type SecretsChoice = "inherit" | "on" | "off";

/**
 * The drawer's audience: all members, role groups, project owners, custom RBAC
 * groups, or named API keys reading as Admins do (ADR-208). Empty means no one.
 */
export interface AudienceFormState {
  admins: boolean;
  allMembers: boolean;
  members: boolean;
  viewers: boolean;
  projectOwner: boolean;
  groupIds: string[];
  apiKeyIds: string[];
}

export const EMPTY_AUDIENCE_FORM: AudienceFormState = {
  admins: false,
  allMembers: false,
  members: false,
  viewers: false,
  projectOwner: false,
  groupIds: [],
  apiKeyIds: [],
};

/**
 * The audience as picker values, one entry per selected group:
 * `allMembers`, `projectOwner`, `role:admins|members|viewers`, `group:<id>`, `apiKey:<id>`.
 */
export const ALL_MEMBERS_VALUE = "allMembers";
export const API_KEY_VALUE_PREFIX = "apiKey:";
export const PROJECT_OWNER_VALUE = "projectOwner";
export const ROLE_VALUES = {
  admins: "role:admins",
  members: "role:members",
  viewers: "role:viewers",
} as const;

export function audienceToSelection(audience: AudienceFormState): string[] {
  const values: string[] = [];
  if (audience.allMembers) values.push(ALL_MEMBERS_VALUE);
  if (audience.projectOwner) values.push(PROJECT_OWNER_VALUE);
  if (audience.admins) values.push(ROLE_VALUES.admins);
  if (audience.members) values.push(ROLE_VALUES.members);
  if (audience.viewers) values.push(ROLE_VALUES.viewers);
  for (const id of audience.groupIds) values.push(`group:${id}`);
  for (const id of audience.apiKeyIds) values.push(`${API_KEY_VALUE_PREFIX}${id}`);
  return values;
}

export function selectionToAudience(values: string[]): AudienceFormState {
  return {
    allMembers: values.includes(ALL_MEMBERS_VALUE),
    projectOwner: values.includes(PROJECT_OWNER_VALUE),
    admins: values.includes(ROLE_VALUES.admins),
    members: values.includes(ROLE_VALUES.members),
    viewers: values.includes(ROLE_VALUES.viewers),
    groupIds: values.filter((v) => v.startsWith("group:")).map((v) => v.slice("group:".length)),
    apiKeyIds: values
      .filter((v) => v.startsWith(API_KEY_VALUE_PREFIX))
      .map((v) => v.slice(API_KEY_VALUE_PREFIX.length)),
  };
}

/**
 * Collapse rule for the audience picker: "All members" already covers every
 * other group, so picking it replaces the whole selection, and picking
 * anything narrower drops it. A key is not a member, so keys stay either way.
 */
export function applyAudienceSelection(previous: string[], next: string[]): string[] {
  const isKey = (v: string) => v.startsWith(API_KEY_VALUE_PREFIX);
  const keys = next.filter(isKey);
  const pickedAllMembers =
    next.includes(ALL_MEMBERS_VALUE) && !previous.includes(ALL_MEMBERS_VALUE);
  if (pickedAllMembers) return [ALL_MEMBERS_VALUE, ...keys];
  const addedNarrower = next.some(
    (v) => v !== ALL_MEMBERS_VALUE && !isKey(v) && !previous.includes(v),
  );
  const removedAdmins = [ROLE_VALUES.admins, ALL_MEMBERS_VALUE].some(
    (v) => previous.includes(v) && !next.includes(v),
  );
  return keysReadAsAdmins(
    addedNarrower ? next.filter((v) => v !== ALL_MEMBERS_VALUE) : next,
    removedAdmins,
  );
}

/**
 * A key reads as Admins do (ADR-208): picking one keeps Admins; removing Admins, or All
 * members which holds them, drops the keys.
 */
function keysReadAsAdmins(next: string[], removedAdmins: boolean): string[] {
  const adminsSee = next.includes(ROLE_VALUES.admins) || next.includes(ALL_MEMBERS_VALUE);
  if (adminsSee || !next.some((v) => v.startsWith(API_KEY_VALUE_PREFIX))) return next;
  if (removedAdmins) return next.filter((v) => !v.startsWith(API_KEY_VALUE_PREFIX));
  return [...next, ROLE_VALUES.admins];
}

/** Whether a content category is Restricted: only those may name keys (ADR-208). */
export function restrictsContentCategory(dispositions: RuleFormState["dispositions"]): boolean {
  return Object.values(dispositions).includes("restrict");
}

/** New content choices; only a restricted content category may name keys, so they go with it. */
export function withDispositions(
  form: RuleFormState,
  dispositions: RuleFormState["dispositions"],
): RuleFormState {
  if (restrictsContentCategory(dispositions)) return { ...form, dispositions };
  return { ...form, dispositions, audience: { ...form.audience, apiKeyIds: [] } };
}

/** A custom attribute rule row as edited in the drawer. */
export interface CustomAttributeFormRow {
  pattern: string;
  disposition: CustomAttributeDisposition;
}

export function audienceConfig(audience: AudienceFormState): Audience {
  const out: Audience = {};
  if (audience.admins) out.admins = true;
  if (audience.allMembers) out.allMembers = true;
  if (audience.members) out.members = true;
  if (audience.viewers) out.viewers = true;
  if (audience.projectOwner) out.projectOwner = true;
  if (audience.groupIds.length > 0) out.groupIds = [...audience.groupIds];
  if (audience.apiKeyIds.length > 0) out.apiKeyIds = [...audience.apiKeyIds];
  return out;
}

function audienceToFormState(audience: Audience | ResolvedAudience | undefined): AudienceFormState {
  return {
    admins: audience?.admins ?? false,
    allMembers: audience?.allMembers ?? false,
    members: audience?.members ?? false,
    viewers: audience?.viewers ?? false,
    projectOwner: audience?.projectOwner ?? false,
    groupIds: [...(audience?.groupIds ?? [])],
    apiKeyIds: [...(audience?.apiKeyIds ?? [])],
  };
}

/** Trimmed, non-empty rows with at least one literal (non-`*`) character. */
export function validCustomAttributeRows(rows: CustomAttributeFormRow[]): CustomAttributeFormRow[] {
  return rows
    .map((row) => ({ ...row, pattern: row.pattern.trim() }))
    .filter((row) => row.pattern.length > 0 && row.pattern.replaceAll("*", "").length > 0);
}

export function buildRuleConfig({
  dispositions,
  audience,
  piiChoice,
  piiEntities,
  piiExceptPatterns,
  piiFields,
  piiSkipCategories,
  piiReadAround,
  secretsChoice,
  secretsPatterns,
  customAttributes,
}: {
  dispositions: Record<ContentCategory, CategoryChoice>;
  audience: AudienceFormState;
  piiChoice: PiiChoice;
  piiEntities: string[];
  piiExceptPatterns: string[];
  piiFields: string[];
  piiSkipCategories: ContentCategory[];
  piiReadAround?: PiiReadAround | undefined;
  secretsChoice: SecretsChoice;
  secretsPatterns: string[];
  customAttributes: CustomAttributeFormRow[];
}): DataPrivacyConfig {
  const categories = categoriesConfig({ dispositions, audience });
  const config: DataPrivacyConfig = {};
  if (Object.keys(categories).length > 0) config.categories = categories;
  if (piiChoice !== "inherit") {
    config.pii = piiConfig({
      level: piiChoice,
      piiEntities,
      piiExceptPatterns,
      piiFields,
      piiSkipCategories,
      piiReadAround,
    });
  }
  if (secretsChoice !== "inherit") {
    const patterns = secretsPatterns.map((p) => p.trim()).filter(Boolean);
    config.secrets = {
      enabled: secretsChoice === "on",
      ...(secretsChoice === "on" && patterns.length > 0 ? { customPatterns: patterns } : {}),
    };
  }
  const attributeRows = validCustomAttributeRows(customAttributes);
  if (attributeRows.length > 0) {
    config.customAttributes = attributeRows.map((row) => customAttributeRule({ row, audience }));
  }
  return config;
}

/** The PII block of a rule that sets a level; each list only where its level uses it. */
function piiConfig({
  level,
  piiEntities,
  piiExceptPatterns,
  piiFields,
  piiSkipCategories,
  piiReadAround,
}: Pick<
  RuleFormState,
  "piiEntities" | "piiExceptPatterns" | "piiFields" | "piiSkipCategories" | "piiReadAround"
> & {
  level: PiiLevel;
}): NonNullable<DataPrivacyConfig["pii"]> {
  const exceptions =
    level === "disabled" ? [] : piiExceptPatterns.map((p) => p.trim()).filter(Boolean);
  const scopesModel = scopesPiiModel(level);
  const fields = scopesModel ? validPiiFields(piiFields) : [];
  const skipCategories = scopesModel
    ? CONTENT_CATEGORIES.filter((category) => piiSkipCategories.includes(category))
    : [];
  return {
    level,
    ...(level === "custom" ? { entities: [...piiEntities].toSorted() } : {}),
    ...(exceptions.length > 0 ? { exceptPatterns: exceptions } : {}),
    ...(fields.length > 0 ? { fields } : {}),
    ...(skipCategories.length > 0 ? { skipCategories } : {}),
    ...(level === "strict" && piiReadAround ? { readAround: piiReadAround } : {}),
  };
}

/** Whether a level runs deep detection, so model fields and skipped categories apply. */
export function scopesPiiModel(level: PiiChoice): boolean {
  return level === "strict" || level === "custom";
}

/** The most model fields one rule holds, as the contract allows. */
export const PII_FIELDS_MAX = 50;

/** Trimmed, non-empty and distinct field names, in the order the admin typed them. */
export function validPiiFields(fields: string[]): string[] {
  return [...new Set(fields.map((field) => field.trim()).filter(Boolean))];
}

/** Why a model field name is refused, or null when it is accepted. */
export function piiFieldError(field: string): string | null {
  return field.trim().length > PII_FIELD_MAX_LENGTH
    ? `A field name holds at most ${PII_FIELD_MAX_LENGTH} characters`
    : null;
}

const PII_FIELD_MAX_LENGTH = 128;

function categoriesConfig({
  dispositions,
  audience,
}: {
  dispositions: Record<ContentCategory, CategoryChoice>;
  audience: AudienceFormState;
}): NonNullable<DataPrivacyConfig["categories"]> {
  const categories: NonNullable<DataPrivacyConfig["categories"]> = {};
  for (const category of CONTENT_CATEGORIES) {
    const choice = dispositions[category];
    if (choice === "inherit") continue;
    if (choice === "restrict") {
      categories[category] = {
        disposition: "restrict",
        audience: audienceConfig(audience),
      };
    } else {
      categories[category] = { disposition: choice };
    }
  }
  return categories;
}

function customAttributeRule({
  row,
  audience,
}: {
  row: CustomAttributeFormRow;
  audience: AudienceFormState;
}): NonNullable<DataPrivacyConfig["customAttributes"]>[number] {
  return row.disposition === "restrict"
    ? {
        pattern: row.pattern,
        disposition: "restrict" as const,
        // No key reads an attribute rule, so only the content categories name keys.
        audience: audienceConfig({ ...audience, apiKeyIds: [] }),
      }
    : { pattern: row.pattern, disposition: "drop" as const };
}

/** The drawer's editable form state. Every control can resolve to "inherit". */
export interface RuleFormState {
  dispositions: Record<ContentCategory, CategoryChoice>;
  audience: AudienceFormState;
  piiChoice: PiiChoice;
  /** Selected entity names, only meaningful when piiChoice === "custom". */
  piiEntities: string[];
  /** Do-not-redact exception regexes, meaningful at any redacting level. */
  piiExceptPatterns: string[];
  /** JSON keys whose values alone go to deep detection; strict and custom only. */
  piiFields: string[];
  /** Content categories deep detection never reads; strict and custom only. */
  piiSkipCategories: ContentCategory[];
  /** The patterns deep detection reads around, set by LangWatch: shown and saved as they are. */
  piiReadAround?: PiiReadAround | undefined;
  secretsChoice: SecretsChoice;
  secretsPatterns: string[];
  customAttributes: CustomAttributeFormRow[];
}

const INHERIT_DISPOSITIONS: Record<ContentCategory, CategoryChoice> = {
  input: "inherit",
  output: "inherit",
  system: "inherit",
  tools: "inherit",
};

/**
 * A blank rule: every control inherits, so a saved-as-is rule changes nothing.
 * The drawer surfaces what each field resolves to next to the "Inherit" choice,
 * so the admin sees the inherited posture before overriding any field.
 */
export function inheritFormState(): RuleFormState {
  return {
    dispositions: { ...INHERIT_DISPOSITIONS },
    audience: { ...EMPTY_AUDIENCE_FORM, admins: true },
    piiChoice: "inherit",
    piiEntities: [],
    piiExceptPatterns: [],
    piiFields: [],
    piiSkipCategories: [],
    secretsChoice: "inherit",
    secretsPatterns: [],
    customAttributes: [],
  };
}

/**
 * The resolved policy a rule at `scopeType` inherits: project → team
 * baseline, team/department → organization baseline, organization →
 * platform default. Used only to label the "Inherit" choice.
 */
export function inheritedBaselineForScope({
  scopeType,
  effectiveTeam,
  effectiveOrganization,
}: {
  scopeType: "ORGANIZATION" | "DEPARTMENT" | "TEAM" | "PROJECT";
  effectiveTeam: ResolvedDataPrivacy | null;
  effectiveOrganization: ResolvedDataPrivacy | null;
}): ResolvedDataPrivacy {
  if (scopeType === "PROJECT") {
    return effectiveTeam ?? effectiveOrganization ?? PLATFORM_DEFAULT_DATA_PRIVACY;
  }
  if (scopeType === "TEAM" || scopeType === "DEPARTMENT") {
    return effectiveOrganization ?? PLATFORM_DEFAULT_DATA_PRIVACY;
  }
  return PLATFORM_DEFAULT_DATA_PRIVACY;
}

/**
 * The baseline a project rule inherits: that project's own, department and personal-project
 * tiers included, when the snapshot carries it; else its team's; else the page's team baseline.
 * A rule picked for another project then shows what that project inherits.
 */
export function teamBaselineForProject({
  projectId,
  projects,
  effectiveProjects = {},
  effectiveTeams,
  effectiveTeam,
}: {
  projectId: string | undefined;
  projects: readonly { id: string; teamId: string }[];
  effectiveProjects?: Readonly<Record<string, ResolvedDataPrivacy>>;
  effectiveTeams: Readonly<Record<string, ResolvedDataPrivacy>>;
  effectiveTeam: ResolvedDataPrivacy | null;
}): ResolvedDataPrivacy | null {
  const own = projectId === undefined ? undefined : effectiveProjects[projectId];
  if (own) return own;
  const teamId = projects.find((project) => project.id === projectId)?.teamId;
  return (teamId === undefined ? undefined : effectiveTeams[teamId]) ?? effectiveTeam;
}

/**
 * Reverse of `buildRuleConfig`, for editing: an omitted field shows as
 * "inherit", not a concrete default. The single audience control seeds
 * from the first restrict rule and applies to every restricted item.
 */
export function configToFormState(config: DataPrivacyConfig): RuleFormState {
  const dispositions: Record<ContentCategory, CategoryChoice> = {
    ...INHERIT_DISPOSITIONS,
  };
  let audience: AudienceFormState = { ...EMPTY_AUDIENCE_FORM, admins: true };
  let sawRestrict = false;
  for (const category of CONTENT_CATEGORIES) {
    const setting = config.categories?.[category];
    if (!setting) continue;
    dispositions[category] = setting.disposition;
    if (setting.disposition === "restrict" && !sawRestrict) {
      sawRestrict = true;
      audience = audienceToFormState(setting.audience);
    }
  }
  for (const rule of config.customAttributes ?? []) {
    if (rule.disposition === "restrict" && !sawRestrict) {
      sawRestrict = true;
      audience = audienceToFormState(rule.audience);
    }
  }
  return {
    dispositions,
    audience,
    piiChoice: config.pii?.level ?? "inherit",
    piiEntities: [...(config.pii?.entities ?? [])],
    piiExceptPatterns: [...(config.pii?.exceptPatterns ?? [])],
    piiFields: [...(config.pii?.fields ?? [])],
    piiSkipCategories: [...(config.pii?.skipCategories ?? [])],
    ...(config.pii?.readAround && { piiReadAround: config.pii.readAround }),
    secretsChoice: secretsChoiceOf(config.secrets),
    secretsPatterns: [...(config.secrets?.customPatterns ?? [])],
    customAttributes: (config.customAttributes ?? []).map((rule) => ({
      pattern: rule.pattern,
      disposition: rule.disposition,
    })),
  };
}

function secretsChoiceOf(secrets: DataPrivacyConfig["secrets"]): SecretsChoice {
  if (!secrets) return "inherit";
  return secrets.enabled ? "on" : "off";
}

const CATEGORY_SUMMARY_LABELS: Record<ContentCategory, string> = {
  input: "Input",
  output: "Output",
  system: "System instructions",
  tools: "Tool calls",
};

const PII_SUMMARY_LABELS: Record<PiiLevel, string> = {
  disabled: "PII redaction off",
  essential: "PII redaction",
  strict: "Strict PII redaction",
  custom: "Custom PII redaction",
};

const DISPOSITION_SUMMARY_LABELS: Record<Disposition, string> = {
  capture: "captured",
  restrict: "restricted",
  drop: "dropped",
};

/**
 * One-line human summary of a rule's config, for the rules table. Every field
 * present in the config is an explicit override (including a `capture` /
 * essential / secrets-on override of a stricter parent), so each one is listed.
 */
export function ruleSummary(config: DataPrivacyConfig): string {
  const parts: string[] = [];
  for (const category of CONTENT_CATEGORIES) {
    const disposition = config.categories?.[category]?.disposition;
    if (disposition) {
      parts.push(`${CATEGORY_SUMMARY_LABELS[category]} ${DISPOSITION_SUMMARY_LABELS[disposition]}`);
    }
  }
  const keys = namedApiKeyIds(config).length;
  if (keys > 0) {
    parts.push(
      keys === 1
        ? "1 API key reads restricted content"
        : `${keys} API keys read restricted content`,
    );
  }
  const attributeRules = config.customAttributes?.length ?? 0;
  if (attributeRules > 0) {
    parts.push(attributeRules === 1 ? "1 attribute rule" : `${attributeRules} attribute rules`);
  }
  if (config.pii) parts.push(...piiSummaryParts(config.pii));
  if (config.secrets) parts.push(...secretsSummaryParts(config.secrets));
  return parts.length > 0 ? parts.join(" · ") : "Inherits everything";
}

function secretsSummaryParts(secrets: NonNullable<DataPrivacyConfig["secrets"]>): string[] {
  const parts = [secrets.enabled ? "Secrets redaction" : "Secrets redaction off"];
  const patterns = secrets.customPatterns?.length ?? 0;
  if (patterns > 0) {
    parts.push(patterns === 1 ? "1 secret pattern" : `${patterns} secret patterns`);
  }
  return parts;
}

function piiSummaryParts(pii: NonNullable<DataPrivacyConfig["pii"]>): string[] {
  const parts: string[] = [];
  if (pii.level === "custom") {
    const count = pii.entities?.length ?? 0;
    parts.push(count === 1 ? "Custom PII (1 type)" : `Custom PII (${count} types)`);
  } else {
    parts.push(PII_SUMMARY_LABELS[pii.level]);
  }
  const exceptions = pii.exceptPatterns?.length ?? 0;
  if (exceptions > 0) {
    parts.push(exceptions === 1 ? "1 PII exception" : `${exceptions} PII exceptions`);
  }
  const fields = pii.fields?.length ?? 0;
  if (fields > 0) {
    parts.push(fields === 1 ? "Deep detection on 1 field" : `Deep detection on ${fields} fields`);
  }
  if (pii.readAround?.mode === "redact") {
    const { length } = pii.readAround.patterns;
    parts.push(`Deep detection around ${length} ${length === 1 ? "pattern" : "patterns"}`);
  }
  for (const category of pii.skipCategories ?? []) {
    parts.push(`${CATEGORY_SUMMARY_LABELS[category]} skip deep detection`);
  }
  return parts;
}

/** Whether the built config persists nothing (every control inherits). */
export function isEmptyRuleConfig(config: DataPrivacyConfig): boolean {
  return Object.keys(config).length === 0;
}

/**
 * Order-independent structural equality of two configs, for gating Save on an
 * edit: the button enables only when the built config differs from the rule it
 * is editing.
 */
export function configsEqual(a: DataPrivacyConfig, b: DataPrivacyConfig): boolean {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.keys(value as Record<string, unknown>)
          .toSorted()
          .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
      );
    }
    return value;
  };
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}
