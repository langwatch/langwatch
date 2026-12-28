/**
 * How an organisation's private ClickHouse gets its LangWatchQL key map: from PostgreSQL
 * ("postgres"), from a managed server's copy of those rows ("local"), or from rows LangWatch
 * pushes ("pushed"). Callers log variable names, never the value (ADR-200).
 * @see specs/lwql/isolation.feature
 */
import { organizationVariablesOf } from "./lwql-organization-variables.rules.ts";
import type { LwqlFamilyNameSplit } from "./lwql-private-reader.rules.ts";

export const LWQL_PRIVATE_KEY_MAP_ENV_PREFIX = "LWQL_PRIVATE_KEY_MAP__";

export type LwqlKeyMapMode = "pushed" | "postgres" | "local";

/** An organisation's mode, or the variables that made it unreadable: it is refused everywhere. */
export type LwqlKeyMapModeResult =
  | { readonly kind: "mode"; readonly mode: LwqlKeyMapMode }
  | { readonly kind: "refused"; readonly variables: readonly string[] };

export interface LwqlPrivateKeyMapModes {
  /** Only organisations with a readable variable; an absent one is postgres mode. */
  readonly modes: ReadonlyMap<string, LwqlKeyMapMode>;
  /** Organisation to every variable naming it: a wrong value, a second one, a pushed placement. */
  readonly refused: ReadonlyMap<string, readonly string[]>;
  /** Variables naming no organisation (empty, or starting `_`): warn by name, change nothing. */
  readonly ignored: readonly string[];
}

/** How the id of a placement starts: one database that many organisations share. */
const PLACEMENT_ID_PREFIX = "placement_";

export function isPlacementId({ organizationId }: { organizationId: string }): boolean {
  return organizationId.startsWith(PLACEMENT_ID_PREFIX);
}

/**
 * Case-sensitive on purpose: `Pushed` is a typo to surface, not a mode to guess. A push writes the
 * projects an organisation owns and a placement owns none, so `pushed` is refused there.
 */
function readMode({
  organizationId,
  value,
}: {
  organizationId: string;
  value: string;
}): { kind: "mode"; mode: LwqlKeyMapMode } | { kind: "unreadable" } {
  if (value === "postgres" || value === "local") return { kind: "mode", mode: value };
  const isPlacement = isPlacementId({ organizationId });
  if (value === "pushed" && !isPlacement) return { kind: "mode", mode: value };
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
  const { byOrganization, ignored } = organizationVariablesOf({
    source,
    prefix: LWQL_PRIVATE_KEY_MAP_ENV_PREFIX,
    nameOf,
  });
  const modes = new Map<string, LwqlKeyMapMode>();
  const refused = new Map<string, readonly string[]>();
  for (const [organizationId, entries] of byOrganization) {
    const read =
      entries.length === 1 ? readMode({ organizationId, value: entries[0]!.value }) : null;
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
