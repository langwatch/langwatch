import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { parseImageCodeSteps } from "../../packages/upgrade/src/gate/image-code-steps.ts";

function steps(root: string) {
  const name = resolve(root, "packages/upgrade/releases/image/code-steps.json");
  return parseImageCodeSteps({ name, text: readFileSync(name, "utf8") });
}

async function render(root: string) {
  const src = resolve(root, "modules/analytics/process/src");
  const services = `${src}/features/provisioning/services`;
  const { LWQL_VIEW_CATALOG: views } = await import(`${src}/rules/lwql-view-catalog.rules.ts`);
  const { SHIPPED_LWQL_DEDUP: dedup } = await import(
    `${services}/langwatch-ql-view-statements.service.ts`
  );
  const { LangWatchQLViewProvisioningService } = await import(
    `${services}/langwatch-ql-view-provisioning.service.ts`
  );
  const renderer = LangWatchQLViewProvisioningService.create();
  const names = {
    database: "analytics",
    restrictedUser: "reader",
    settingsProfile: "profile",
    keyMapTable: "key_map",
    tenantSetting: "custom_tenant",
  };
  const sql = new Map<string, string>();
  for (const view of views) {
    const input = { names, sourceDatabase: "source", views: [view], dedup };
    const filled = view.join?.filled;
    // Include parameterised twins and both sides of the grant and backfill switches.
    const statements: string[] = [];
    for (const traceRemovalsGranted of [true, false]) {
      for (const filledTables of [new Set(), new Set(filled ? [filled.table] : [])]) {
        statements.push(
          ...renderer.setupStatements({ ...input, traceRemovalsGranted, filledTables }),
        );
      }
    }
    sql.set(view.name, JSON.stringify(statements));
  }
  if (!sql.size) throw new Error("Empty LWQL catalog");
  return sql;
}

const base = process.argv[2];
if (!base) throw new Error("Expected the base archive directory");
const before = await render(base);
const after = await render(".");
// Missing views are created by the periodic check. Only existing views can stay stale.
const changed = [...before.keys()].filter(
  (name) => after.has(name) && before.get(name) !== after.get(name),
);
const existing = new Set(steps(base).map((step) => step.id));
const refresh = steps(".").find(
  (step) =>
    step.owner === "analytics" &&
    step.mode === "blocking" &&
    /^analytics:reprovision-lwql-[a-z0-9]/.test(step.id) &&
    !existing.has(step.id),
);
if (changed.length && !refresh) {
  throw new Error(
    `LWQL view SQL changed: ${changed.join(", ")}. Add a new blocking ` +
      "analytics:reprovision-lwql-<change> step in analytics.module.ts and regenerate " +
      "the image code steps (ADR-159).",
  );
}
console.log(`LWQL catalog (${before.size} base views). Changed: ${changed.join(", ") || "none"}.`);
