// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/** Spec: specs/observability/ai-error-content.feature */
import type { GovernanceIngestionSource } from "@langwatch/enterprise-governance-contract";
import type * as Observability from "@langwatch/observability";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { GovernanceIngestCostService } from "../../features/ingest/services/governance-ingest-cost.service.ts";

const MARKER = "zq7marka";
const warned = vi.hoisted(() => vi.fn());

vi.mock("@langwatch/observability", async (importOriginal) => ({
  ...(await importOriginal<typeof Observability>()),
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: warned, error: vi.fn() }),
}));

type Members = Parameters<typeof GovernanceIngestCostService.create>[0];

describe("given a source whose transform the gateway refuses", () => {
  /** @scenario "A refused transform statement is logged by its place" */
  it("logs where the first refusal is, without the statement it quotes", async () => {
    const extract = vi.fn(() => []);
    const service = GovernanceIngestCostService.create({
      costEvents: { extract },
      directory: createApiFixture<Members["directory"]>(),
      ottl: {
        transform: async () => ({
          ok: false as const,
          errors: [{ statementIndex: 2, line: 1, col: 14, message: `unexpected "${MARKER}"` }],
        }),
      },
    });

    await service.extractCostEvents({
      source: createApiFixture<GovernanceIngestionSource>({
        id: "source-1",
        parserConfig: { ottlStatements: [`set(${MARKER})`] },
      }),
      body: new ArrayBuffer(0),
      contentType: "application/json",
      parsed: { resourceLogs: [] },
    });

    expect(extract).toHaveBeenCalledWith({ resourceLogs: [] });
    expect(warned).toHaveBeenCalledTimes(1);
    expect(warned.mock.calls[0]?.[0]).toEqual({
      sourceId: "source-1",
      errorCount: 1,
      firstStatementIndex: 2,
      firstLine: 1,
      firstColumn: 14,
      firstErrorLength: 21,
    });
  });
});
