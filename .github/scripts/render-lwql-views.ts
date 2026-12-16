import { createHash } from "node:crypto";

import { LangWatchQLViewProvisioningService } from "../../modules/analytics/process/src/features/provisioning/services/langwatch-ql-view-provisioning.service.ts";
import { SHIPPED_LWQL_DEDUP } from "../../modules/analytics/process/src/features/provisioning/services/langwatch-ql-view-statements.service.ts";
import { LWQL_VIEW_CATALOG } from "../../modules/analytics/process/src/rules/lwql-view-catalog.rules.ts";

// The guard runs this same file in each tree so every import resolves on that revision.
function render() {
  const renderer = LangWatchQLViewProvisioningService.create();
  const names = {
    database: "analytics",
    restrictedUser: "reader",
    settingsProfile: "profile",
    keyMapTable: "key_map",
    tenantSetting: "custom_tenant",
  };
  const sql = new Map<string, string>();
  for (const view of LWQL_VIEW_CATALOG) {
    const input = { names, sourceDatabase: "source", views: [view], dedup: SHIPPED_LWQL_DEDUP };
    const filled = view.join?.filled;
    // Include parameterised twins and both sides of the grant and backfill switches.
    const statements: string[] = [];
    for (const traceRemovalsGranted of [true, false]) {
      for (const filledTables of [new Set<string>(), new Set(filled ? [filled.table] : [])]) {
        statements.push(
          ...renderer.setupStatements({ ...input, traceRemovalsGranted, filledTables }),
        );
      }
    }
    sql.set(view.name, createHash("sha256").update(JSON.stringify(statements)).digest("hex"));
  }
  if (!sql.size) throw new Error("Empty LWQL catalog");
  return sql;
}

process.stdout.write(JSON.stringify([...render()]));
