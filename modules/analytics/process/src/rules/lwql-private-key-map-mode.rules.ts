/**
 * How an organisation's private ClickHouse gets its LangWatchQL key map: read from the
 * PostgreSQL-engine table ("postgres") or from rows LangWatch pushes to it ("pushed"). The
 * variable's value is never echoed: callers log variable names only (ADR-200).
 * @see specs/lwql/isolation.feature
 */
import type { LwqlFamilyNameSplit } from "./lwql-private-reader.rules.ts";

export const LWQL_PRIVATE_KEY_MAP_ENV_PREFIX = "LWQL_PRIVATE_KEY_MAP__";

export type LwqlKeyMapMode = "pushed" | "postgres";

/** An organisation's mode, or the variables that made it unreadable: it is refused everywhere. */
export type LwqlKeyMapModeResult =
  | { readonly kind: "mode"; readonly mode: LwqlKeyMapMode }
  | { readonly kind: "refused"; readonly variables: readonly string[] };

export interface LwqlPrivateKeyMapModes {
  /** Only organisations with a readable variable; an absent one is postgres mode. */
  readonly modes: ReadonlyMap<string, LwqlKeyMapMode>;
  /** Organisation to every variable naming it, for a wrong value or a second variable. */
  readonly refused: ReadonlyMap<string, readonly string[]>;
  /** Variables naming no organisation (empty, or starting `_`): warn by name, change nothing. */
  readonly ignored: readonly string[];
}

/** Case-sensitive on purpose: `Pushed` is a typo to surface, not a mode to guess. */
function readMode({
  value,
}: {
  value: string;
}): { kind: "mode"; mode: LwqlKeyMapMode } | { kind: "unreadable" } {
  if (value === "pushed" || value === "postgres") return { kind: "mode", mode: value };
  return { kind: "unreadable" };
}

/** Pure and total; the organisation follows the variable's last `__`, as the other families. */
export function parsePrivateKeyMapModes({
  source,
  nameOf,
}: {
  source: Readonly<Record<string, string | undefined>>;
  nameOf: LwqlFamilyNameSplit;
}): LwqlPrivateKeyMapModes {
  const byOrganization = new Map<string, { variable: string; value: string }[]>();
  const ignored: string[] = [];
  for (const [variable, value] of Object.entries(source)) {
    if (!variable.startsWith(LWQL_PRIVATE_KEY_MAP_ENV_PREFIX) || value === undefined) continue;
    const { organizationId } = nameOf({ prefix: LWQL_PRIVATE_KEY_MAP_ENV_PREFIX, variable });
    if (organizationId === "" || organizationId.startsWith("_")) {
      ignored.push(variable);
      continue;
    }
    byOrganization.set(organizationId, [
      ...(byOrganization.get(organizationId) ?? []),
      { variable, value },
    ]);
  }

  const modes = new Map<string, LwqlKeyMapMode>();
  const refused = new Map<string, readonly string[]>();
  for (const [organizationId, entries] of byOrganization) {
    const read = entries.length === 1 ? readMode({ value: entries[0]!.value }) : null;
    if (read?.kind === "mode") {
      modes.set(organizationId, read.mode);
    } else {
      refused.set(
        organizationId,
        entries.map((entry) => entry.variable),
      );
    }
  }
  return { modes, refused, ignored };
}

/** The organisation's mode: postgres where no variable names it, refused where one is
 * unreadable. */
export function keyMapModeOf({
  organizationId,
  parsed,
}: {
  organizationId: string;
  parsed: LwqlPrivateKeyMapModes;
}): LwqlKeyMapModeResult {
  const variables = parsed.refused.get(organizationId);
  if (variables !== undefined) return { kind: "refused", variables };
  return { kind: "mode", mode: parsed.modes.get(organizationId) ?? "postgres" };
}

/** The organisations the periodic push visits: readable `pushed` only, in id order. */
export function pushedOrganizationIds({ parsed }: { parsed: LwqlPrivateKeyMapModes }): string[] {
  return [...parsed.modes]
    .filter(([organizationId, mode]) => mode === "pushed" && !parsed.refused.has(organizationId))
    .map(([organizationId]) => organizationId)
    .toSorted((a, b) => a.localeCompare(b));
}
