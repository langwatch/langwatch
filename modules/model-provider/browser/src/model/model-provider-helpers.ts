import {
  MASKED_KEY_PLACEHOLDER,
  PUBLIC_CREDENTIAL_FIELDS,
} from "@langwatch/model-provider-contract";

/** Extracts provider key from model string (e.g., "openai/gpt-4" -> "openai") */
export function getProviderFromModel(model: string): string {
  return model.split("/")[0] ?? "";
}

/**
 * Whether a credential field holds a secret — drives password masking,
 * redaction and partial-write keeps. Defaults to yes: a field is public
 * only when `PUBLIC_CREDENTIAL_FIELDS` names it, covering new fields by default.
 */
export function isSecretCredentialField(key: string): boolean {
  return !PUBLIC_CREDENTIAL_FIELDS.has(key);
}

/**
 * Stand-in value used to ask the schema "does filling this field in change
 * anything?". Shaped like a URL so it also satisfies `.url()` fields; the
 * comparison is differential, so the exact value never leaks anywhere.
 */
const CREDENTIAL_PROBE_VALUE = "https://probe.invalid";

type ParsedIssue = { path?: (string | number)[]; message?: string };

function credentialIssues(keysSchema: unknown, values: Record<string, string>): Set<string> {
  const schema = keysSchema as {
    safeParse?: (value: unknown) => {
      success: boolean;
      error?: { issues?: ParsedIssue[] };
    };
  };
  if (typeof schema?.safeParse !== "function") return new Set();
  const result = schema.safeParse(values);
  if (result.success) return new Set();
  return new Set(
    (result.error?.issues ?? []).map(
      (issue) => `${(issue.path ?? []).join(".")}|${issue.message ?? ""}`,
    ),
  );
}

/**
 * Whether the schema objects to this key being blank, given everything else
 * the form currently holds. Differential rather than "did the parse fail":
 * an unrelated invalid field must not make every other field look required.
 */
function schemaDemandsKey({
  keysSchema,
  values,
  key,
}: {
  keysSchema: unknown;
  values: Record<string, string>;
  key: string;
}): boolean {
  const whenBlank = credentialIssues(keysSchema, { ...values, [key]: "" });
  if (whenBlank.size === 0) return false;
  const whenFilled = credentialIssues(keysSchema, {
    ...values,
    [key]: CREDENTIAL_PROBE_VALUE,
  });
  for (const issue of whenBlank) {
    if (!whenFilled.has(issue)) return true;
  }
  return false;
}

/**
 * Requiredness is derived from the schema against values typed so far (not static), since some
 * providers accept either an API key or a base URL. `optionalKeys` can only relax it further,
 * never tighten it. Values are trimmed first so whitespace-only counts as blank.
 */
export function getRequiredCredentialKeys({
  keysSchema,
  fieldSchemas,
  values,
  optionalKeys,
}: {
  keysSchema: unknown;
  fieldSchemas: Record<string, unknown>;
  values: Record<string, string>;
  optionalKeys?: readonly string[] | undefined;
}): Set<string> {
  const keys = Object.keys(fieldSchemas ?? {});
  const declaredOptional = optionalKeys ? new Set(optionalKeys) : undefined;
  const trimmedValues = Object.fromEntries(
    Object.entries(values ?? {}).map(([key, value]) => [key, value?.trim() ?? ""]),
  );
  const blankValues = Object.fromEntries(keys.map((key) => [key, ""]));

  const required = new Set<string>();
  for (const key of keys) {
    const isDeclaredRequired = declaredOptional
      ? !declaredOptional.has(key)
      : !(
          (fieldSchemas[key] as { isOptional?: () => boolean } | undefined)?.isOptional?.() ?? false
        );
    if (!isDeclaredRequired) continue;

    // Only a schema that demands this key on an empty form has an opinion
    // worth following. Otherwise the field is `.nullable().optional()` for
    // storage reasons alone and the declared answer stands.
    const alwaysDemanded = schemaDemandsKey({
      keysSchema,
      values: blankValues,
      key,
    });
    if (alwaysDemanded && !schemaDemandsKey({ keysSchema, values: trimmedValues, key })) {
      continue;
    }
    required.add(key);
  }
  return required;
}

/**
 * The credential fields still missing when the customer hits Save.
 * Used to place a schema-wide message (one that names no single field)
 * next to an input the customer can act on.
 */
export function getEmptyRequiredCredentialKeys({
  requiredKeys,
  values,
}: {
  requiredKeys: Set<string>;
  values: Record<string, string>;
}): string[] {
  return [...requiredKeys].filter((key) => (values[key] ?? "").trim() === "");
}

/** Returns visible credential keys for provider (Azure has special API Gateway handling) */
export function getDisplayKeysForProvider(
  providerName: string,
  useApiGateway: boolean,
  schemaShape: Record<string, unknown>,
): Record<string, unknown> {
  if (providerName === "azure") {
    if (useApiGateway) {
      return {
        AZURE_API_GATEWAY_BASE_URL: schemaShape.AZURE_API_GATEWAY_BASE_URL,
        AZURE_API_GATEWAY_VERSION: schemaShape.AZURE_API_GATEWAY_VERSION,
      };
    }
    return {
      AZURE_OPENAI_API_KEY: schemaShape.AZURE_OPENAI_API_KEY,
      AZURE_OPENAI_ENDPOINT: schemaShape.AZURE_OPENAI_ENDPOINT,
      AZURE_OPENAI_API_VERSION: schemaShape.AZURE_OPENAI_API_VERSION,
      AZURE_OPENAI_DECISIONS_DEPLOYMENT: schemaShape.AZURE_OPENAI_DECISIONS_DEPLOYMENT,
      AZURE_DECISION_1_DEPLOYMENT: schemaShape.AZURE_DECISION_1_DEPLOYMENT,
    };
  }

  return schemaShape;
}

/** Builds credential form state, preserving prior user input.
 * When provider is enabled but has no stored keys (using env vars),
 * API key fields will show MASKED_KEY_PLACEHOLDER.
 */
export function buildCustomKeyState({
  displayKeyMap,
  storedKeys,
  previousKeys,
  options,
}: {
  displayKeyMap: Record<string, unknown>;
  storedKeys: Record<string, unknown>;
  previousKeys?: Record<string, string>;
  options?: { providerEnabledWithEnvVars?: boolean };
}): Record<string, string> {
  if (previousKeys?.MANAGED) {
    return previousKeys;
  }
  const result: Record<string, string> = {};
  const hasStoredKeys = Object.keys(storedKeys ?? {}).length > 0;
  const isUsingEnvVars = options?.providerEnabledWithEnvVars && !hasStoredKeys;

  Object.keys(displayKeyMap ?? {}).forEach((key) => {
    const wasPreviouslySet = previousKeys ? Object.hasOwn(previousKeys, key) : false;
    if (wasPreviouslySet) {
      const previousValue = previousKeys?.[key];
      if (typeof previousValue === "string") {
        result[key] = previousValue;
        return;
      }
    }

    const storedValue = storedKeys[key];
    if (typeof storedValue === "string") {
      result[key] = storedValue;
    } else if (isUsingEnvVars && isSecretCredentialField(key)) {
      // Provider is enabled via env vars - show MASKED for API key fields
      result[key] = MASKED_KEY_PLACEHOLDER;
    } else {
      result[key] = "";
    }
  });

  return result;
}

/**
 * Detects if user has entered a new (non-masked) API key in the form.
 * Used to determine if validation should run even when provider uses env vars.
 *
 * @param customKeys - The form state containing API keys
 * @returns true if user entered a real API key value (not masked, not empty)
 */
export function hasUserEnteredNewApiKey(customKeys: Record<string, string>): boolean {
  return Object.entries(customKeys).some(
    ([key, value]) => isSecretCredentialField(key) && isTypedSecret(value),
  );
}

/** What is left of the mask after a partial edit: a real key never holds this run. */
const MASK_RUN = "••••";

/** A secret value the user typed: not empty, and not the mask or what is left of it. */
export function isTypedSecret(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "" && !value.includes(MASK_RUN);
}

/** An edit to a masked field keeps only what was typed: the mask is never part of a key. */
export function withoutMask(value: string): string {
  if (!value.includes(MASK_RUN)) return value;
  return value.replace(MASKED_KEY_PLACEHOLDER.replace(/•+$/, ""), "").replace(/•/g, "");
}

/**
 * Whether one credential field now holds something other than what was
 * stored. Emptying counts: it's how a base URL gets removed, and reading
 * that as "nothing happened" left Save disabled with no way to undo it.
 */
function credentialFieldChanged({
  value,
  storedValue,
}: {
  value: string | undefined;
  storedValue: unknown;
}): boolean {
  const current = value?.trim() ?? "";
  const stored = typeof storedValue === "string" ? storedValue.trim() : "";
  return current !== stored;
}

/**
 * Detects if user has modified any non-API-key fields (like URLs).
 * Used to determine if validation/save should run when using env vars.
 *
 * @param customKeys - The current form state
 * @param initialKeys - The initial stored keys (empty for env var providers)
 * @returns true if any non-API-key field differs from what was stored
 */
export function hasUserModifiedNonApiKeyFields(
  customKeys: Record<string, string>,
  initialKeys: Record<string, unknown>,
): boolean {
  return Object.entries(customKeys).some(
    ([key, value]) =>
      !isSecretCredentialField(key) &&
      credentialFieldChanged({ value, storedValue: initialKeys[key] }),
  );
}

/**
 * Whether any credential has changed: a public field that differs from the stored one, or a
 * secret the customer typed. An emptied or masked secret is not an edit; removing a stored
 * secret is its own action.
 */
export function hasUserModifiedAnyCredential({
  customKeys,
  initialKeys,
}: {
  /** The current form state. */
  customKeys: Record<string, string>;
  /** The stored keys the form was seeded from. */
  initialKeys: Record<string, unknown>;
}): boolean {
  return Object.entries(customKeys).some(([key, value]) =>
    isSecretCredentialField(key)
      ? isTypedSecret(value)
      : credentialFieldChanged({ value, storedValue: initialKeys[key] }),
  );
}

/**
 * Drops the form-only `concealed` flag before comparing, so a whole-object diff against the
 * stored list doesn't report every untouched form as dirty. Order is kept: reordering is a
 * real edit.
 */
export function headerSignature(
  headers: { key: string; value: string }[] | null | undefined,
): string {
  return JSON.stringify((headers ?? []).map(({ key, value }) => [key, value]));
}

/**
 * Whether "Use as Default Provider" auto-enables when opening the drawer.
 * With the legacy default-model scalar columns gone, only the "first
 * provider in the project" case remains — any further one needs opt-in.
 */
export function shouldAutoEnableAsDefault({
  enabledProvidersCount,
}: {
  enabledProvidersCount: number;
}): boolean {
  return enabledProvidersCount <= 1;
}
