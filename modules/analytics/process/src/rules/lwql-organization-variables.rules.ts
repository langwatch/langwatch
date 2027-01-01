/**
 * One private family's variables, `<PREFIX><label>__<organizationId>`, by the organisation each
 * names. Names and values only: what a value means is its own family's rule (ADR-200).
 * @see specs/lwql/isolation.feature
 */
import type { LwqlFamilyNameSplit } from "./lwql-private-reader.rules.ts";

export interface LwqlOrganizationVariable {
  readonly variable: string;
  readonly value: string;
}

/** Pure and total; the organisation follows the variable's last `__`, as `nameOf` splits it. */
export function organizationVariablesOf({
  source,
  prefix,
  nameOf,
}: {
  source: Readonly<Record<string, string | undefined>>;
  prefix: string;
  nameOf: LwqlFamilyNameSplit;
}): {
  readonly byOrganization: ReadonlyMap<string, readonly LwqlOrganizationVariable[]>;
  /** Variables naming no organisation: empty, or an id starting `_`, a mistyped separator. */
  readonly ignored: readonly string[];
} {
  const byOrganization = new Map<string, LwqlOrganizationVariable[]>();
  const ignored: string[] = [];
  for (const [variable, value] of Object.entries(source)) {
    if (!variable.startsWith(prefix) || value === undefined) continue;
    const { organizationId } = nameOf({ prefix, variable });
    if (organizationId === "" || organizationId.startsWith("_")) {
      ignored.push(variable);
      continue;
    }
    const entries = byOrganization.get(organizationId) ?? [];
    byOrganization.set(organizationId, [...entries, { variable, value }]);
  }
  return { byOrganization, ignored };
}
