import {
  MASKED_KEY_PLACEHOLDER,
  type ModelProviderHeaderWrite,
} from "@langwatch/model-provider-contract";

import { isSecretCredentialField, isTypedSecret } from "./model-provider-helpers.ts";

/**
 * How the drawer puts credentials on the wire: a stored secret never goes back, masked or not.
 * Rule: specs/model-providers/provider-configuration.feature.
 */

/** The secret fields the stored row holds a value for. */
export function storedSecretFields(
  storedKeys: Record<string, unknown> | null | undefined,
): string[] {
  return Object.entries(storedKeys ?? {})
    .filter(
      ([key, value]) => isSecretCredentialField(key) && typeof value === "string" && value !== "",
    )
    .map(([key]) => key);
}

/** The keys a save sends: every public field as shown, a secret only when typed. */
export function keysForWire(customKeys: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(customKeys).filter(
      ([key, value]) => !isSecretCredentialField(key) || isTypedSecret(value),
    ),
  );
}

/**
 * The stored secrets a save removes: the ones the user removed, and, when Azure switches between
 * its direct endpoint and its API gateway, the ones the new mode no longer shows.
 */
export function clearedSecretsFor({
  storedKeys,
  customKeys,
  removed,
  displayKeys,
  modeSwitched,
}: {
  storedKeys: Record<string, unknown> | null | undefined;
  customKeys: Record<string, string>;
  removed: readonly string[];
  displayKeys: Record<string, unknown>;
  modeSwitched: boolean;
}): string[] {
  const stored = storedSecretFields(storedKeys);
  const hidden = modeSwitched ? stored.filter((key) => !(key in displayKeys)) : [];
  return [...new Set([...removed, ...hidden])].filter(
    (key) => stored.includes(key) && !isTypedSecret(customKeys[key]),
  );
}

/**
 * The headers a save sends: a typed value, or the stored header whose value to keep. A row the
 * drawer added itself goes only once a value is typed in it.
 */
export function headersForWire(
  headers: readonly { key: string; value: string; storedKey?: string; automatic?: boolean }[],
): ModelProviderHeaderWrite[] {
  return headers
    .filter(({ key }) => key.trim() !== "")
    .filter(({ value, automatic }) => !automatic || isTypedSecret(value))
    .map(({ key, value, storedKey }) => {
      if (isTypedSecret(value)) return { key, value };
      if (storedKey && storedKey !== key) return { key, storedKey };
      return { key };
    });
}

/** The refusals without those about a stored secret, which the drawer only holds as its mask. */
export function refusalsOfTypedValues<Issue extends { path?: PropertyKey[] }>({
  issues,
  values,
}: {
  issues: readonly Issue[];
  values: Record<string, unknown>;
}): Issue[] {
  return issues.filter(({ path }) => values[String(path?.[0])] !== MASKED_KEY_PLACEHOLDER);
}

/** The values to validate: a stored secret left empty still counts as there, unless removed. */
export function keysForValidation({
  customKeys,
  storedKeys,
  removed,
}: {
  customKeys: Record<string, string>;
  storedKeys: Record<string, unknown> | null | undefined;
  removed: readonly string[];
}): Record<string, string> {
  const kept = storedSecretFields(storedKeys).filter((key) => !removed.includes(key));
  return {
    ...customKeys,
    ...Object.fromEntries(
      kept
        .filter((key) => !isTypedSecret(customKeys[key]))
        .map((key) => [key, MASKED_KEY_PLACEHOLDER]),
    ),
  };
}
