/**
 * @vitest-environment node
 * A default SDK search hides Langy's turns by the trace_summaries Origin column, so its count
 * and page-id statements never load a trace's Attributes map.
 * @see modules/trace/specs/trace-summaries-origin-column.feature
 */
import type { Project, ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { GetAllTracesForProjectInput } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { TraceCanonicalisationService } from "#features/derivation/services/trace-canonicalisation.service";

import { ownProof } from "../../__tests__/support/authorization-proofs.fixture.ts";
import { mappedLegacyRead } from "../../features/legacy/repositories/clickhouse/__tests__/support/legacy-trace-mapping.support.ts";
import type { TraceClickHouseClient } from "../../repositories/clickhouse/clickhouse.trace-member-client.repository.ts";
import { MemoryTraceOriginColumnRepository } from "../../repositories/memory/memory.trace-origin-column.repository.ts";
import { createTraceAppHarness } from "./support/trace-app.harness.ts";

const PROJECT_ID = "project-1";
const PROTECTIONS = { canSeeCosts: true, canSeeCapturedInput: true, canSeeCapturedOutput: true };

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

function regularProject(): ProjectApi {
  const findById = vi.fn<ProjectApi["findById"]>(
    async () => ({ id: PROJECT_ID, isPersonal: false }) as Project,
  );
  return createApiFixture<ProjectApi>({ findById }, "projects");
}

/** The count and page-id statements a default search sends, its filter compiled by the app. */
async function searchStatements(
  dependencies: Parameters<typeof createTraceAppHarness>[0] = {},
): Promise<string[]> {
  const app = createTraceAppHarness({ projects: regularProject(), ...dependencies });
  const window = { from: Date.now() - 86_400_000, to: Date.now() };
  const filterWhere = await app.compileExplorerTraceFilter({
    query: "",
    tenantId: PROJECT_ID,
    timeRange: window,
  });

  const query = vi.fn(async (_input: { query: string }) => ({
    json: async (): Promise<unknown[]> => [],
  }));
  const client = createApiFixture<TraceClickHouseClient>({ query });
  const read = mappedLegacyRead({
    resolveClickHouseClient: async () => client,
    traceCanonicalisation: TraceCanonicalisationService.create(),
  });
  const search: GetAllTracesForProjectInput = {
    projectId: PROJECT_ID,
    startDate: window.from,
    endDate: window.to,
    filters: {},
    pageSize: 1000,
  };
  await read.listAllTracesForProject(search, PROTECTIONS, {
    filterWhere,
    authorization: ownProof({ projectId: PROJECT_ID }),
    ownRead: ownProof({ projectId: PROJECT_ID }),
  });

  return query.mock.calls.slice(0, 2).map(([input]) => input.query);
}

describe("a default SDK trace search", () => {
  describe("given a regular project whose target has the Origin column", () => {
    /** @scenario "A default search reads origin from the Origin column, not the Attributes map" */
    it("hides Langy's turns by the Origin column in the count and page-id statements", async () => {
      const [count, ids] = await searchStatements();

      for (const statement of [count, ids]) {
        expect(statement).toContain("Origin NOT IN ({hiddenOrigins:Array(String)})");
        expect(statement).not.toContain("Attributes[");
      }
    });
  });

  describe("given a regular project whose target goose has not given the Origin column yet", () => {
    /** @scenario "A search on a target without the Origin column reads origin from the Attributes map" */
    it("hides Langy's turns by the Attributes map, as before", async () => {
      const [count, ids] = await searchStatements({
        originColumn: MemoryTraceOriginColumnRepository.create({ present: false }),
      });

      for (const statement of [count, ids]) {
        expect(statement).toContain(
          "if(Attributes['langwatch.origin'] = '', 'application', Attributes['langwatch.origin']) NOT IN",
        );
      }
    });
  });
});
