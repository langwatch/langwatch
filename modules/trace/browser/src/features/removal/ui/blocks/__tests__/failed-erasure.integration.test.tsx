/**
 * A failed erasure request on Data deletion: the history and the record read Failed, and each
 * offers Retry. Spec: modules/trace/specs/trace-removal.feature
 * @vitest-environment jsdom
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import type { ErasureDetail } from "../../../model/erasure-request-format.ts";
import { FAILED_REQUEST_NOTE } from "../../../model/removal-copy.ts";
import { ErasureRecordDrawer } from "../erasure-record-drawer.tsx";
import { ErasureRequestsTable } from "../erasure-requests-table.tsx";

afterEach(cleanup);

const FAILED: ErasureDetail = {
  id: "traceerasure_000000abcd0042",
  requestedAt: Date.UTC(2026, 11, 2, 10, 42),
  requestedBy: { id: "user-ana", name: "Ana Ruiz", email: "ana@acme.com" },
  subject: { kind: "user_id", userId: "cust_8812", source: "settings" },
  reference: "DSR-2291",
  traceCount: 1_284,
  filedTraceCount: 1_284,
  erasedTraceCount: 1_092,
  status: "failed",
  progressPercent: 85,
  finishedAt: null,
  projects: [{ id: "project-support", name: "support-agent" }],
  timeline: [
    { at: Date.UTC(2026, 11, 2, 10, 42), kind: "requested" },
    { at: Date.UTC(2026, 11, 2, 10, 42), kind: "marked" },
    { at: Date.UTC(2026, 11, 2, 10, 43), kind: "erasing_started" },
    {
      at: Date.UTC(2026, 11, 2, 11, 10),
      kind: "failed",
      projectId: "project-support",
      owner: "stored-object",
      detail: "Object storage refused the delete",
    },
  ],
};

describe("given a request whose erasure ran out of retries", () => {
  describe("when Ana opens the request history", () => {
    /** @scenario "A failed request shows Failed with a Retry action" */
    it("reads Failed and its Retry asks for that request", async () => {
      const onRetryRequest = vi.fn();
      renderWithDesignSystem(
        <ErasureRequestsTable
          rows={[FAILED]}
          onOpenRecord={vi.fn()}
          onRetryRequest={onRetryRequest}
          retryingRequestId={undefined}
        />,
      );

      expect(screen.getByText("Failed")).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: /Retry/ }));
      expect(onRetryRequest).toHaveBeenCalledWith(FAILED.id);
    });
  });

  describe("when Ana opens its record", () => {
    /** @scenario "A failed request shows Failed with a Retry action" */
    it("says the traces stay hidden, names the failure and offers Retry", async () => {
      const onRetryErasure = vi.fn();
      renderWithDesignSystem(
        <ErasureRecordDrawer
          requestId={FAILED.id}
          detail={FAILED}
          loading={false}
          error={false}
          onRetry={vi.fn()}
          onRetryErasure={onRetryErasure}
          onClose={vi.fn()}
          onDownloadPdf={vi.fn()}
          onDownloadCsv={vi.fn()}
        />,
      );

      expect(screen.getByTestId("erasure-failed-note")).toHaveTextContent(FAILED_REQUEST_NOTE);
      expect(
        screen.getByText(
          /Erasing media failed in support-agent: Object storage refused the delete/,
        ),
      ).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: /Retry/ }));
      expect(onRetryErasure).toHaveBeenCalledTimes(1);
    });
  });

  describe("when a done request is listed", () => {
    it("offers no Retry", () => {
      renderWithDesignSystem(
        <ErasureRequestsTable
          rows={[{ ...FAILED, status: "done", progressPercent: 100 }]}
          onOpenRecord={vi.fn()}
          onRetryRequest={vi.fn()}
          retryingRequestId={undefined}
        />,
      );
      expect(screen.queryByRole("button", { name: /Retry/ })).not.toBeInTheDocument();
    });
  });
});
