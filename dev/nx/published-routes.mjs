import { fileURLToPath } from "node:url";

import { publishedOperations } from "../../packages/oxlint-rules/src/rules/rest-route-published.mjs";

// The published `METHOD /path` list as a lint input: printed by the reader langwatch/rest-route
// itself uses, so an OpenAPI schema or description edit relints nothing (ADR-150).
const root = fileURLToPath(new URL("../..", import.meta.url));

const routes = [...publishedOperations(root)].toSorted((a, b) => (a < b ? -1 : 1));

process.stdout.write(`${routes.join("\n")}\n`);
