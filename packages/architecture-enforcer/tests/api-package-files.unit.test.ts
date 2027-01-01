import { readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../..");
const API_SOURCE = join(root, "packages/api/src");

/**
 * The whole source surface of `@langwatch/api`, named file by file. The legacy
 * builder family (and the 66 files only it reached) is gone: this IS the
 * package now, and the two assertions below hold it there in both directions.
 */
const TARGET_FILES = new Set([
  "index.ts",
  "access-policy.ts",
  "route-registry.ts",
  "composition.ts",
  "dates.ts",
  "errors.ts",
  "handler-arguments.ts",
  "json-text-field.ts",
  // What a transport answers when a handler's value breaks its output schema.
  "output-salvage.ts",
  // How that failure's issue path is logged: declared keys only.
  "output-issue-path.ts",
  "ports.ts",
  // Alone in its file, so a contract that names it does not load the WebSocket host.
  "protocol-connection.ts",
  "schema.ts",
  "sse-keepalive.ts",
  "websocket.ts",
  // Raw HTTP and raw socket doors (record section 8).
  "raw-http.ts",
  "raw-socket.ts",
  "access/index.ts",
  "access/access.ts",
  "access/decision-record.ts",
  "access/declaration.ts",
  "access/declared-middleware.ts",
  "access/input-permission.ts",
  // ADR-272: how long one answer lets an open stream or socket go on, and the socket's own check.
  "access/open-socket-access.ts",
  // Transport hosting: HTTP mux, API hosts and browser bundle (record section 4).
  "hosting/index.ts",
  "hosting/api-door.ts",
  "hosting/session-reader.ts",
  "hosting/api-discovery.ts",
  "hosting/browser-bundle.ts",
  "hosting/embedded-document.ts",
  "hosting/framed-document.ts",
  "hosting/http-mux.ts",
  "hosting/openapi-document.ts",
  "hosting/transport-hosts.ts",
  "hosting/transport-selection.ts",
  // Headers, CSP and client address.
  "policy/browser-origin.ts",
  "policy/index.ts",
  "policy/client-address.ts",
  // Internal routes answer only the private network (ADR-224).
  "policy/internal-network.ts",
  // The raw request target: the connect host's routes, no dot segments (ADR-225).
  "policy/request-target-scope.ts",
  "policy/content-security-policy.ts",
  "policy/defaults.ts",
  "policy/security-headers.ts",
  // The transport files. Anything else under rest/ or trpc/ is a regression.
  "rest/index.ts",
  "rest/addressing.ts",
  "rest/bearer-identity.ts",
  "rest/browser-session.ts",
  "rest/byte-stream.ts",
  // The address a front-door budget counts: IPv6 by its /64.
  "rest/caller-address-bucket.ts",
  "rest/cli-token-identity.ts",
  "rest/client-fault-telemetry.ts",
  "rest/confirmation.ts",
  "rest/credential-census.ts",
  "rest/credential.ts",
  "rest/credential-census.ts",
  "rest/declaration.ts",
  "rest/door.ts",
  "rest/host.ts",
  "rest/idempotency.ts",
  "rest/key-credential.ts",
  "rest/legacy-error.ts",
  "rest/openapi.ts",
  "rest/otlp-path-alias.ts",
  "rest/request-principal.ts",
  "rest/request.ts",
  "rest/response.ts",
  "rest/response-kind.ts",
  "rest/runtime.ts",
  "rest/security.ts",
  "rest/staff-access.ts",
  "rest/repositories/prisma/prisma.idempotency-receipt.ts",
  "trpc/index.ts",
  "trpc/audit.ts",
  "trpc/client-outdated.ts",
  "trpc/compose.ts",
  "trpc/host.ts",
  "trpc/infinite-input.ts",
  // ADR-272: every subscription passes it, so an open stream ends once its reader is refused.
  "trpc/open-stream-access.ts",
  "trpc/policy.ts",
  "trpc/runtime.ts",
  "trpc/sse.ts",
  "trpc/throttle.ts",
  // The browser door, folded in from @langwatch/platform-api-client.
  "web/index.ts",
  "web/module-api.ts",
  "web/trpc-query-key.ts",
]);

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sourceFiles(path);
    if (!entry.name.endsWith(".ts")) return [];
    if (/\.test(-d)?\.ts$/.test(entry.name)) return [];
    return [relative(API_SOURCE, path).split("\\").join("/")];
  });
}

describe("the @langwatch/api source surface", () => {
  const present = sourceFiles(API_SOURCE).toSorted();

  describe("when the package gains a source file", () => {
    /** @scenario "The api package accepts no new file outside the rebuild target" */
    it("refuses every file the layout does not name", () => {
      const additions = present.filter((file) => !TARGET_FILES.has(file));

      expect(additions).toEqual([]);
    });
  });

  describe("when the package loses a source file", () => {
    /** @scenario "The api package accepts no new file outside the rebuild target" */
    it("ratchets the layout down so a deleted file cannot come back", () => {
      const missing = [...TARGET_FILES].filter((file) => !present.includes(file)).toSorted();

      expect(missing).toEqual([]);
    });
  });
});
