import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { parseImageCodeSteps } from "../../packages/upgrade/src/gate/image-code-steps.ts";

function steps(root: string) {
  const name = resolve(root, "packages/upgrade/releases/image/code-steps.json");
  return parseImageCodeSteps({ name, text: readFileSync(name, "utf8") });
}

function render(root: string) {
  const script = resolve(root, ".github/scripts/render-lwql-views.ts");
  const output = execFileSync(process.execPath, ["--experimental-transform-types", script], {
    encoding: "utf8",
  });
  return new Map<string, string>(JSON.parse(output));
}

const base = process.argv[2];
if (!base) throw new Error("Expected the base archive directory");
const before = render(base);
const after = render(".");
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
