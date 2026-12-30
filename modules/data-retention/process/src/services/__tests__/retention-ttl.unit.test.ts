import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

import {
  buildRetentionTTLExpression,
  hasRetentionTTL,
  TABLE_TTL_CONFIG,
} from "@langwatch/clickhouse-migrations";
import {
  INDEFINITE_DEFAULT_RETENTION_TABLES,
  PRODUCTION_STORAGE_METER_TABLES,
  RETENTION_MANAGED_TABLES,
  RETENTION_TABLE_CATEGORY_MAP,
  RETENTION_TABLES_OUTSIDE_RECONCILER,
  RETENTION_TTL_MANAGED_TABLES,
} from "@langwatch/data-retention-contract/retention-tables";
import { describe, expect, it } from "vitest";

const MIGRATIONS_DIR = join(
  dirname(createRequire(import.meta.url).resolve("@langwatch/clickhouse-migrations")),
  "..",
  "migrations",
);

/**
 * Migration numbers move whenever a branch rebases past someone else's, so
 * these assertions match on the descriptive half of the filename instead.
 */
const migrationEndingIn = (suffix: string): string => {
  const matches = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(suffix));
  if (matches.length !== 1) {
    throw new Error(`expected exactly one migration ending in ${suffix}, found ${matches.length}`);
  }
  return join(MIGRATIONS_DIR, matches[0]!);
};

describe("buildRetentionTTLExpression", () => {
  // The IF(_retention_days > 0, ...) guard is a safety net: every row has a
  // finite retention, so 0 should never occur, but without the guard a stray
  // 0 evaluates to the anchor date and the row is deleted on the next merge.
  // The guard maps 0 to the far-future 2106-01-01 sentinel instead.
  describe("when retentionTTLColumn is set", () => {
    it("builds correct IF expression for DateTime columns", () => {
      const config = TABLE_TTL_CONFIG.find((c) => c.table === "stored_spans")!;
      const expr = buildRetentionTTLExpression(config);
      expect(expr).toBe(
        "IF(_retention_days > 0, toDateTime(StartTime) + toIntervalDay(_retention_days), toDateTime('2106-01-01')) DELETE",
      );
    });

    it("uses custom expression for event_log UInt64 column", () => {
      const config = TABLE_TTL_CONFIG.find((c) => c.table === "event_log")!;
      const expr = buildRetentionTTLExpression(config);
      expect(expr).toBe(
        "IF(_retention_days > 0, toDateTime(EventOccurredAt / 1000) + toIntervalDay(_retention_days), toDateTime('2106-01-01')) DELETE",
      );
    });

    // Regression: ScheduledAt and StartedAt on evaluation_runs are both
    // Nullable(DateTime64(3)), which CH rejects in TTL expressions with
    // BAD_TTL_EXPRESSION (code 450). The anchor must be UpdatedAt — non-null
    // and partition-aligned with `toYearWeek(UpdatedAt)`.
    it("evaluation_runs anchors retention on the non-null partition key", () => {
      const config = TABLE_TTL_CONFIG.find((c) => c.table === "evaluation_runs")!;
      expect(config.retentionTTLColumn).toBe("UpdatedAt");
      const expr = buildRetentionTTLExpression(config);
      expect(expr).toBe(
        "IF(_retention_days > 0, toDateTime(UpdatedAt) + toIntervalDay(_retention_days), toDateTime('2106-01-01')) DELETE",
      );
    });

    it("Langy analytics anchors retention on its immutable event time", () => {
      const config = TABLE_TTL_CONFIG.find((entry) => entry.table === "langy_analytics_events")!;
      expect(config.retentionTTLColumn).toBe("OccurredAt");
      expect(buildRetentionTTLExpression(config)).toBe(
        "IF(_retention_days > 0, toDateTime(OccurredAt) + toIntervalDay(_retention_days), toDateTime('2106-01-01')) DELETE",
      );
    });

    it("Instant Evals results anchor retention on their trace's time", () => {
      const config = TABLE_TTL_CONFIG.find((entry) => entry.table === "eval_results")!;
      expect(config.retentionTTLColumn).toBe("OccurredAt");
      expect(buildRetentionTTLExpression(config)).toBe(
        "IF(_retention_days > 0, toDateTime(OccurredAt) + toIntervalDay(_retention_days), toDateTime('2106-01-01')) DELETE",
      );
    });

    /** @scenario "trace_labels is under the traces retention category" */
    it("trace labels are traces data aged on their write time", () => {
      expect(RETENTION_TABLE_CATEGORY_MAP.trace_labels).toBe("traces");
      const config = TABLE_TTL_CONFIG.find((entry) => entry.table === "trace_labels")!;
      const expr = buildRetentionTTLExpression(config);
      expect(expr).toBe(
        "IF(_retention_days > 0, toDateTime(UpdatedAt) + toIntervalDay(_retention_days), toDateTime('2106-01-01')) DELETE",
      );
      const migration = readFileSync(migrationEndingIn("_trace_labels.sql"), "utf8");
      expect(migration).toContain(`TTL ${expr}`);
      expect(migration).toContain("`_retention_days` UInt16 DEFAULT 0");
    });
  });

  describe("when retentionTTLColumn is not set", () => {
    it("returns null for billable_events", () => {
      const config = TABLE_TTL_CONFIG.find((c) => c.table === "billable_events")!;
      const expr = buildRetentionTTLExpression(config);
      expect(expr).toBeNull();
    });
  });
});

describe("hasRetentionTTL", () => {
  it("detects retention TTL in engine metadata", () => {
    const engineFull =
      "ReplacingMergeTree(UpdatedAt) TTL toDateTime(OccurredAt) + toIntervalDay(49) TO VOLUME 'cold', IF(_retention_days > 0, ...) DELETE";
    expect(hasRetentionTTL(engineFull)).toBe(true);
  });

  it("returns false when no retention TTL", () => {
    const engineFull =
      "ReplacingMergeTree(UpdatedAt) TTL toDateTime(OccurredAt) + toIntervalDay(49) TO VOLUME 'cold'";
    expect(hasRetentionTTL(engineFull)).toBe(false);
  });
});

/** Every migrated table that holds `_retention_days`, with its CREATE statement. */
function tablesStampingRetention(): Map<string, string> {
  const definitions = new Map<string, string>();
  const stamping = new Set<string>();
  for (const name of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql"))) {
    const file = readFileSync(join(MIGRATIONS_DIR, name), "utf8");
    const sql = (file.split("+goose Down")[0] ?? "").replace(/^\s*--.*$/gm, "");
    for (const statement of sql.split(";")) {
      const dropped = /\bDROP TABLE IF EXISTS\s+(?:\S+\.)?(\w+)/.exec(statement)?.[1];
      if (dropped !== undefined) stamping.delete(dropped);
      const [, verb, table] =
        /\b(CREATE TABLE IF NOT EXISTS|CREATE TABLE|ALTER TABLE)\s+(?:\S+\.)?`?(\w+)`?/.exec(
          statement,
        ) ?? [];
      if (table === undefined) continue;
      if (verb !== "ALTER TABLE") definitions.set(table, statement);
      const adds = verb !== "ALTER TABLE" || /ADD COLUMN[^,]*_retention_days/.test(statement);
      if (adds && statement.includes("_retention_days")) stamping.add(table);
    }
  }
  return new Map([...stamping].map((table) => [table, definitions.get(table) ?? ""]));
}

describe("the retention lists", () => {
  /** @scenario "Every table that stamps a retention is in one of the retention lists" */
  it("name every migrated table that stamps a retention", () => {
    const listed = new Set<string>([
      ...RETENTION_MANAGED_TABLES,
      ...INDEFINITE_DEFAULT_RETENTION_TABLES,
    ]);
    const stamping = [...tablesStampingRetention().keys()];
    // An id index is raised with its source; the gateway's follow its ledgers' fixed window.
    const sources = [...listed, "gateway_spend", "gateway_budget_ledger_events"];
    const isListed = (table: string) =>
      listed.has(table) ||
      sources.some(
        (source) =>
          table.startsWith(`${source}_`) &&
          /^_(by_\w+_)?id_index$/.test(table.slice(source.length)),
      );
    const unlisted = stamping.filter((table) => !isListed(table));

    expect(unlisted).toEqual([]);
    expect(stamping).toEqual(expect.arrayContaining([...listed]));
  });

  it("find the delete rule of a table outside the reconciler in its own migration", () => {
    const definitions = tablesStampingRetention();
    const ruleInMigration = RETENTION_TABLES_OUTSIDE_RECONCILER.filter((table) =>
      /TTL\s+IF\(\s*`?_retention_days`? > 0/.test(definitions.get(table) ?? ""),
    );
    // stored_metric_records got its rule at boot, from a reconciler, not from a migration.
    expect(
      RETENTION_TABLES_OUTSIDE_RECONCILER.filter((table) => !ruleInMigration.includes(table)),
    ).toEqual(["stored_metric_records"]);
    for (const table of RETENTION_TABLES_OUTSIDE_RECONCILER) {
      expect(RETENTION_TTL_MANAGED_TABLES).not.toContain(table);
      expect(TABLE_TTL_CONFIG.find((c) => c.table === table)).toBeUndefined();
    }
  });
});

describe("RETENTION_MANAGED_TABLES", () => {
  it("includes all 31 retention-managed tables", () => {
    expect(RETENTION_MANAGED_TABLES).toHaveLength(31);
    expect(RETENTION_MANAGED_TABLES).toContain("stored_spans");
    expect(RETENTION_MANAGED_TABLES).toContain("event_log");
    expect(RETENTION_MANAGED_TABLES).toContain("trace_summaries");
    expect(RETENTION_MANAGED_TABLES).toContain("metric_data_points");
    expect(RETENTION_MANAGED_TABLES).toContain("log_records");
    expect(RETENTION_MANAGED_TABLES).toContain("metric_series");
    expect(RETENTION_MANAGED_TABLES).toContain("metric_time_rollups");
    expect(RETENTION_MANAGED_TABLES).toContain("stored_metric_records");
    // ADR-034 Phase 2 (slim) + Phase 1 (rollup) — both derive from trace events
    // and age on the same per-project retention policy as trace_summaries.
    expect(RETENTION_MANAGED_TABLES).toContain("trace_analytics");
    expect(RETENTION_MANAGED_TABLES).toContain("trace_analytics_rollup");
    expect(RETENTION_MANAGED_TABLES).toContain("trace_evaluation_analytics");
    expect(RETENTION_MANAGED_TABLES).toContain("trace_labels");
    // ADR-034 Phase 6 — eval mirrors; age with the eval-pipeline retention
    // (currently categorised "traces" until eval split-out lands).
    expect(RETENTION_MANAGED_TABLES).toContain("evaluation_analytics");
    expect(RETENTION_MANAGED_TABLES).toContain("evaluation_analytics_rollup");
    // ADR-189: every Instant Evals judgment expires with its trace.
    expect(RETENTION_MANAGED_TABLES).toContain("eval_results");
    expect(RETENTION_MANAGED_TABLES).toContain("eval_results_by_question");
    expect(RETENTION_MANAGED_TABLES).toContain("langy_analytics_events");
    expect(RETENTION_MANAGED_TABLES).toContain("simulation_runs");
    expect(RETENTION_MANAGED_TABLES).toContain("suite_runs");
    expect(RETENTION_MANAGED_TABLES).toContain("experiment_runs");
    expect(RETENTION_MANAGED_TABLES).toContain("experiment_run_items");
    expect(RETENTION_MANAGED_TABLES).toContain("dspy_steps");
  });

  it("does not include billable_events", () => {
    expect(RETENTION_MANAGED_TABLES).not.toContain("billable_events");
  });

  it("every retention table the reconciler manages has retentionTTLColumn configured", () => {
    for (const table of RETENTION_TTL_MANAGED_TABLES) {
      const config = TABLE_TTL_CONFIG.find((c) => c.table === table);
      expect(config, `${table} missing from TABLE_TTL_CONFIG`).toBeDefined();
      expect(config!.retentionTTLColumn, `${table} missing retentionTTLColumn`).toBeDefined();
    }
  });
});

describe("gateway_spend retention exemption", () => {
  // Billing records must never be governed by tenant retention: policies are
  // customer-shrinkable to weeks and retroactively rewrite _retention_days
  // across every mapped table. The spend table follows the usage-estimate
  // ledgers instead: a fixed 13-month TTL declared in its own migration, and
  // total absence from the reconciler config so MODIFY TTL never rewrites
  // that clause. If either assertion here fails, someone has wired billing
  // data into tenant retention and a 35-day tenant policy would start
  // hard-deleting invoiceable rows.
  /** @scenario Billing records are exempt from tenant retention and keep a fixed thirteen month window */
  it("is absent from tenant retention and from the TTL reconciler config", () => {
    expect(RETENTION_MANAGED_TABLES).not.toContain("gateway_spend");
    expect(TABLE_TTL_CONFIG.find((c) => c.table === "gateway_spend")).toBeUndefined();
  });

  it("declares its fixed 13-month delete in the migration itself", () => {
    const migration = readFileSync(join(MIGRATIONS_DIR, "00067_create_gateway_spend.sql"), "utf8");
    expect(migration).toContain("TTL toDateTime(OccurredAt) + INTERVAL 13 MONTH DELETE");
    expect(migration).not.toContain("_retention_days");
  });
});

describe("usage_trace_meter retention exemption", () => {
  // Entitlement's trace meter is billing-grade, like gateway_spend: a fixed 13-month TTL in its own
  // migration, outside tenant retention and the reconciler, so no tenant policy shortens it.
  /** @scenario "The trace meter keeps a fixed thirteen month window outside tenant retention" */
  it("is absent from tenant retention, the indefinite list and the TTL reconciler config", () => {
    expect(RETENTION_TTL_MANAGED_TABLES).not.toContain("usage_trace_meter");
    expect(INDEFINITE_DEFAULT_RETENTION_TABLES).not.toContain("usage_trace_meter");
    expect(TABLE_TTL_CONFIG.find((c) => c.table === "usage_trace_meter")).toBeUndefined();
  });

  it("declares its fixed 13-month delete in a migration", () => {
    const migration = readFileSync(migrationEndingIn("_create_usage_trace_meter.sql"), "utf8");
    expect(migration).toContain("TTL toDateTime(Month) + INTERVAL 13 MONTH DELETE");
    expect(migration).not.toContain("_retention_days");
  });
});

describe("governance cost tables keep data indefinitely by default", () => {
  // Zero (`_retention_days`'s default) is the indefinite sentinel — deleted
  // only if a day count is deliberately stamped. These tables stay OUT of
  // RETENTION_TABLE_CATEGORY_MAP and IN INDEFINITE_DEFAULT_RETENTION_TABLES;
  // the reconciler gates on the union of both.
  const GOVERNANCE_COST_TABLES = [
    "governance_cost_rollup_1d",
    "governance_cost_rollup_charges",
    "governance_cost_rollup_restatement_index",
  ] as const;
  // The two tables the retention-days migration retrofitted; the charges table was born with it.
  const RETROFITTED_TABLES = [
    "governance_cost_rollup_1d",
    "governance_cost_rollup_restatement_index",
  ] as const;

  it.each(GOVERNANCE_COST_TABLES)("%s is in the TTL reconciler config", (table) => {
    expect(TABLE_TTL_CONFIG.find((c) => c.table === table)).toBeDefined();
  });

  it.each(GOVERNANCE_COST_TABLES)(
    "%s is outside the customer retention cascade and the storage meter",
    (table) => {
      expect(RETENTION_MANAGED_TABLES).not.toContain(table);
      expect(RETENTION_TABLE_CATEGORY_MAP).not.toHaveProperty(table);
      expect(PRODUCTION_STORAGE_METER_TABLES).not.toContain(table);
    },
  );

  it.each(GOVERNANCE_COST_TABLES)(
    "%s is in the indefinite-default list and therefore in the reconciler's gate",
    (table) => {
      expect(INDEFINITE_DEFAULT_RETENTION_TABLES).toContain(table);
      expect(RETENTION_TTL_MANAGED_TABLES).toContain(table);
    },
  );

  it("the reconciler gate is the customer set it has a rule for plus the indefinite-default set", () => {
    const outside = new Set<string>(RETENTION_TABLES_OUTSIDE_RECONCILER);
    const reconciled = RETENTION_MANAGED_TABLES.filter((table) => !outside.has(table));
    expect(RETENTION_TTL_MANAGED_TABLES).toEqual([
      ...reconciled,
      ...INDEFINITE_DEFAULT_RETENTION_TABLES,
    ]);
  });

  it.each(GOVERNANCE_COST_TABLES)(
    "%s anchors its retention TTL on Day, with the indefinite sentinel",
    (table) => {
      const config = TABLE_TTL_CONFIG.find((c) => c.table === table)!;
      const expr = buildRetentionTTLExpression(config);
      expect(expr).toBe(
        "IF(_retention_days > 0, toDateTime(Day) + toIntervalDay(_retention_days), toDateTime('2106-01-01')) DELETE",
      );
      // `hasRetentionTTL` matches on this substring, so it is what stops the
      // reconciler re-issuing MODIFY TTL on every boot.
      expect(hasRetentionTTL(expr!)).toBe(true);
    },
  );

  describe("when the migration that installs the column is read", () => {
    /**
     * Only the statements the migration actually RUNS. Every comment line,
     * including the commented-out `down` block, starts with `--`, so
     * dropping them leaves executed SQL alone — an emptied filter fails loudly, not vacuously.
     */
    const executedSql = (): string =>
      readFileSync(migrationEndingIn("_governance_cost_rollup_retention_days.sql"), "utf8")
        .split("\n")
        .filter((line) => line.trim() !== "" && !line.trimStart().startsWith("--"))
        .join("\n");

    it.each(RETROFITTED_TABLES)(
      "adds _retention_days to %s with DEFAULT 0, the keep-forever sentinel",
      (table) => {
        expect(executedSql()).toContain(
          `ALTER TABLE \${CLICKHOUSE_DATABASE}.${table}\n` +
            "  ADD COLUMN IF NOT EXISTS `_retention_days` UInt16 DEFAULT 0 CODEC(Delta(2), ZSTD(1))",
        );
      },
    );

    it.each(RETROFITTED_TABLES)(
      "rewrites %s's TTL to the retention expression in the same migration",
      (table) => {
        expect(executedSql()).toContain(
          `ALTER TABLE \${CLICKHOUSE_DATABASE}.${table}\n` +
            "  MODIFY TTL IF(_retention_days > 0, toDateTime(Day) + toIntervalDay(_retention_days), toDateTime('2106-01-01')) DELETE",
        );
      },
    );

    // The point of the change: after this migration nothing the platform runs
    // installs a fixed timer on these tables. The phrase may survive in the
    // commented-out `down` block; it may not survive anywhere that executes.
    it("leaves no executed statement that reinstalls the 13-month delete", () => {
      const sql = executedSql();
      expect(sql.match(/MODIFY TTL/g) ?? []).toHaveLength(RETROFITTED_TABLES.length);
      expect(sql).not.toContain("INTERVAL 13 MONTH");
    });
  });
});
