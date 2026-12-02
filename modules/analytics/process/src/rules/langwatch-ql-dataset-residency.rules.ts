/**
 * Which PostgreSQL-resident dataset a statement names: a pushed organisation's own server has
 * no link to PostgreSQL, so the service refuses it by name.
 * @see specs/lwql/isolation.feature
 */
import type { LangWatchQLViewDefinition } from "../services/langwatch-ql-catalog-shapes.service.ts";
import { qualifyTableName } from "./langwatch-ql-policy.rules.ts";

/** The first of the qualified `tables` that a PostgreSQL-resident view backs, or null. */
export function postgresResidentDatasetIn({
  tables,
  views,
  database,
}: {
  tables: readonly string[];
  views: readonly LangWatchQLViewDefinition[];
  database: string;
}): string | null {
  const resident = new Map(
    views
      .filter((view) => view.postgres !== undefined)
      .map((view) => [
        qualifyTableName({ table: view.name, defaultDatabase: database }),
        view.name,
      ]),
  );
  const named = tables.find((table) => resident.has(table));
  return named === undefined ? null : (resident.get(named) ?? named);
}
