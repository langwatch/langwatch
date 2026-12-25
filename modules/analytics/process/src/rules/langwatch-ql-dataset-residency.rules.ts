/**
 * Which PostgreSQL-resident dataset a statement names: a pushed organisation's own server has
 * no link to PostgreSQL, so the service refuses it by name.
 * @see specs/lwql/isolation.feature
 */
import { LangWatchQLDatasetNotOnServerError } from "@langwatch/analytics-contract";

import type { LangWatchQLCapabilityDomain } from "../repositories/langwatch-ql-executor.repository.ts";
import type { LangWatchQLViewDefinition } from "../services/langwatch-ql-catalog-shapes.service.ts";
import { qualifyTableName } from "./langwatch-ql-policy.rules.ts";

/** The first of the qualified `tables` a PostgreSQL-resident view backs; undefined when none. */
export function detectPostgresResidentDataset({
  tables,
  views,
  database,
}: {
  tables: readonly string[];
  views: readonly LangWatchQLViewDefinition[];
  database: string;
}): string | undefined {
  // Lowercased as the walk lowercases the policy's database, so `Analytics` still matches.
  const defaultDatabase = database.trim().toLowerCase();
  const resident = new Map(
    views
      .filter((view) => view.postgres !== undefined)
      .map((view) => [qualifyTableName({ table: view.name, defaultDatabase }), view.name]),
  );
  const named = tables.find((table) => resident.has(table));
  return named === undefined ? undefined : (resident.get(named) ?? named);
}

/** Refuses, by the dataset's name, a statement an organisation's own server cannot answer. */
export function assertNoPostgresResidentDataset({
  validation,
  views,
  database,
  capabilityDomain,
}: {
  validation: { readonly tables: readonly string[] };
  views: readonly LangWatchQLViewDefinition[];
  database: string;
  capabilityDomain: LangWatchQLCapabilityDomain;
}): void {
  if (capabilityDomain.kind !== "organisation") return;
  const dataset = detectPostgresResidentDataset({ tables: validation.tables, views, database });
  if (dataset !== undefined) throw new LangWatchQLDatasetNotOnServerError({ dataset });
}
