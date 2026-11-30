/**
 * @vitest-environment node
 * `POST /api/v1/traces/search` when ClickHouse runs out of memory: the real legacy read under
 * the real REST door answers the typed 422 analytics already answers, never a bare 500.
 * @see modules/trace/specs/trace-summaries-origin-column.feature
 */
import {
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
  projectRequestContext,
} from "@langwatch/api/rest";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import type { GetAllTracesForProjectInput, Protections, TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { TraceCanonicalisationService } from "#features/derivation/services/trace-canonicalisation.service";

import { ownProof } from "../../__tests__/support/authorization-proofs.fixture.ts";
import { mappedLegacyRead } from "../../features/legacy/repositories/clickhouse/__tests__/support/legacy-trace-mapping.support.ts";
import type { TraceClickHouseClient } from "../../repositories/clickhouse/clickhouse.trace-member-client.repository.ts";
import { tracesRest, tracesRestCredential } from "../traces.rest.ts";

vi.mock("langwatch", () => ({
  getLangWatchTracer: () => ({
    withActiveSpan: (_name: string, ...args: unknown[]) => {
      const fn = args.length === 1 ? args[0] : args[1];
      return (fn as (span: unknown) => unknown)({
        setAttribute: () => undefined,
        setAttributes: () => undefined,
        addEvent: () => undefined,
      });
    },
  }),
}));

const PROJECT_ID = "project-123";
const PROTECTIONS = { canSeeCapturedInput: true, canSeeCapturedOutput: true };

/** ClickHouse's refusal as `@clickhouse/client` raises it: code 241, its name as `type`. */
function memoryLimitExceeded(): Error {
  return Object.assign(
    new Error(
      "Code: 241. DB::Exception: (total) memory limit exceeded: would use 6.80 GiB: " +
        "while reading column Attributes at table trace_summaries. (MEMORY_LIMIT_EXCEEDED)",
    ),
    { code: "241", type: "MEMORY_LIMIT_EXCEEDED" },
  );
}

function mount() {
  const query = vi.fn(async (_input: { query: string }) => {
    throw memoryLimitExceeded();
  });
  const read = mappedLegacyRead({
    resolveClickHouseClient: async () => createApiFixture<TraceClickHouseClient>({ query }),
    traceCanonicalisation: TraceCanonicalisationService.create(),
  });
  const listTraces: TraceApi["listTraces"] = async ({ query: search, protections, options }) => {
    await read.listAllTracesForProject(
      search as GetAllTracesForProjectInput,
      protections as Protections,
      {
        ...options,
        ownRead: ownProof({ projectId: PROJECT_ID }),
      },
    );
    throw new Error("the read above refuses before a page is built");
  };
  const stub = createApiFixture<TraceApi>({
    listTraces,
    resolveApiKeyProtections: async () => PROTECTIONS,
    compileExplorerTraceFilter: async () => ({ sql: "1 = 1", params: {} }),
  });

  const runtime = createRestRuntime({
    audit: { record: () => {} },
    authorization: restTestAuthorization(),
    identity: {
      authenticate: () => ({
        actor: { type: "user" as const, id: "user-1" },
        scope: { tier: "project" as const, id: PROJECT_ID },
      }),
    },
  });
  const hono = runtime.mount(tracesRest.router(), {
    app: () => stub,
    credential: "project",
    onError: canonicalErrorResponse,
    middlewareContext: [
      bindMiddlewareContext(projectRequestContext, () => ({
        projectSlug: "project-one",
        viewerUserId: null,
        actorId: "user-1",
      })),
      bindMiddlewareContext(tracesRestCredential, () => ({ principal: null })),
    ],
  });

  return {
    send: (body: Record<string, unknown>) =>
      hono.request("http://api.test/api/v1/traces/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
  };
}

describe("POST /api/v1/traces/search", () => {
  describe("when ClickHouse refuses the search for memory", () => {
    /** @scenario "A trace search that runs out of ClickHouse memory answers 422 query_memory_exceeded" */
    it("answers 422 query_memory_exceeded telling the caller to narrow the search", async () => {
      const { send } = mount();

      const res = await send({ startDate: Date.now() - 86_400_000, endDate: Date.now() });
      const body = (await res.json()) as { code?: string; message?: string; tips?: string[] };

      expect(res.status).toBe(422);
      expect(body.code).toBe("query_memory_exceeded");
      expect(JSON.stringify(body)).toMatch(/page size/i);
    });
  });
});
