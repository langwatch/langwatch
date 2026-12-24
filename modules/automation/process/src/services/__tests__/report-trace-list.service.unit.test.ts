/**
 * A scheduled report reads its traces with the platform's own-only proof: no person asks,
 * so automation asks AuthzApi.authorizeInternal as itself (ruling TRACE-PROOF-REPORTS).
 */
import { sealAuthorization } from "@langwatch/authorization";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { TraceApi, TraceListItem, TraceListPage } from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import {
  contentRestriction,
  REDACTED,
} from "../../__tests__/fixtures/content-restriction.fixture.ts";
import { ReportTraceListService } from "../../features/report/services/report-trace-list.service.ts";

const PROJECT_ID = "project-1";
const READER = { type: "internal", codePath: "automation.report-trace-list" } as const;
const PROOF = sealAuthorization({
  actor: READER,
  principal: READER,
  scope: { organizationId: "organization-1" },
  grants: [{ projectId: PROJECT_ID, permissions: ["traces:view"], via: [], kind: "own" }],
  expiresAt: Date.now() + 5 * 60 * 1000,
  purpose: { kind: "operator", entry: "ReportTraceListService.list" },
});
const EMPTY_PAGE: TraceListPage = { items: [], totalHits: 0, nextCursor: null };

function listedTrace(traceId: string): TraceListItem {
  return {
    traceId,
    timestamp: 500,
    input: `question of ${traceId}`,
    output: `answer of ${traceId}`,
    models: ["gpt-5-mini"],
    status: "ok",
    totalCost: 0.01,
    durationMs: 12,
  } as TraceListItem;
}

/** The rows of a report over two traces, on a project that restricts their text or not. */
async function reportRows({
  restricted,
  hidesTools,
  hiddenMetadata,
}: {
  restricted: boolean;
  hidesTools?: boolean;
  hiddenMetadata?: string[];
}) {
  const readTraceList = vi.fn<TraceApi["readTraceList"]>(async () => ({
    items: [listedTrace("trace-1"), listedTrace("trace-2")],
    totalHits: 2,
    nextCursor: null,
  }));
  const hide = contentRestriction({ restricted, hidesTools, hiddenMetadata });
  const askedToHide = vi.fn();
  // vi.fn drops the method's type parameter, so the calls are recorded beside it.
  const hideRestrictedContent: TraceApi["hideRestrictedContent"] = (input) => {
    askedToHide(input);
    return hide(input);
  };
  const service = ReportTraceListService.create({
    traces: { readTraceList, translateTraceFilter: () => null, hideRestrictedContent },
    authz: { authorizeInternal: async () => PROOF },
    baseHost: "https://app.example",
  });
  const rows = await service.list({
    projectId: PROJECT_ID,
    projectSlug: "project-slug",
    query: "",
    from: 0,
    to: 1000,
    limit: 5,
  });
  return { rows, askedToHide };
}

describe("given a scheduled report with a trace query", () => {
  describe("when its trace list is read", () => {
    it("reads with the platform's own-only traces:view proof for the report's project", async () => {
      const authorizeInternal = vi.fn<AuthzApi["authorizeInternal"]>(async () => PROOF);
      const readTraceList = vi.fn<TraceApi["readTraceList"]>(async () => EMPTY_PAGE);
      const translateTraceFilter = vi.fn<TraceApi["translateTraceFilter"]>(() => null);
      const service = ReportTraceListService.create({
        traces: {
          readTraceList,
          translateTraceFilter,
          hideRestrictedContent: contentRestriction({ restricted: false }),
        },
        authz: { authorizeInternal },
        baseHost: "https://app.example",
      });

      await service.list({
        projectId: PROJECT_ID,
        projectSlug: "project-slug",
        query: "status:error",
        from: 0,
        to: 1000,
        limit: 5,
      });

      expect(authorizeInternal).toHaveBeenCalledWith({
        actor: READER,
        projectId: PROJECT_ID,
        permission: "traces:view",
        purpose: { kind: "operator", entry: "ReportTraceListService.list" },
      });
      expect(readTraceList).toHaveBeenCalledWith(
        expect.objectContaining({ authorization: PROOF, pageSize: 5 }),
      );
      expect(translateTraceFilter).toHaveBeenCalledWith(
        expect.objectContaining({ tenantId: PROJECT_ID }),
      );
    });
  });

  describe("when the project restricts trace input and output", () => {
    /** @scenario "A scheduled report lists the same traces without restricted text" */
    it("lists the same traces with the text redacted", async () => {
      const open = await reportRows({ restricted: false });
      const { rows, askedToHide } = await reportRows({ restricted: true });

      expect(open.rows.map(({ input }) => input)).toEqual([
        "question of trace-1",
        "question of trace-2",
      ]);
      expect(rows).toEqual(open.rows.map((row) => ({ ...row, input: REDACTED, output: REDACTED })));
      expect(askedToHide).toHaveBeenCalledWith(expect.objectContaining({ projectId: PROJECT_ID }));
    });
  });

  describe("when the project restricts only its tool calls", () => {
    /** @scenario "A scheduled report hides the whole text when tool calls are restricted" */
    it("lists the same traces with input and output redacted, as an alert does", async () => {
      const open = await reportRows({ restricted: false });
      const { rows } = await reportRows({ restricted: false, hidesTools: true });

      expect(rows).toEqual(open.rows.map((row) => ({ ...row, input: REDACTED, output: REDACTED })));
    });
  });

  describe("when the project restricts the attribute that names the model", () => {
    /** @scenario "A scheduled report hides the model the project restricts" */
    it("lists the same traces with only the model redacted", async () => {
      const open = await reportRows({ restricted: false });
      const { rows } = await reportRows({ restricted: false, hiddenMetadata: ["model"] });

      expect(open.rows.map(({ model }) => model)).toEqual(["gpt-5-mini", "gpt-5-mini"]);
      expect(rows).toEqual(open.rows.map((row) => ({ ...row, model: REDACTED })));
    });
  });
});
