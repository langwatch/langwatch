/**
 * Settings, Data deletion: an admin finds a person's traces and sees the history; a member is
 * told to ask an admin and sees no history.
 * @vitest-environment jsdom
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { type TraceHostApi, TraceHostProvider } from "../../../../../behavior/trace-host.ts";
import { BILLING_LINE_PAGE } from "../../../model/removal-copy.ts";

const { reads, DONE_REQUEST } = vi.hoisted(() => {
  const doneRequest = {
    id: "erasure_000000abcd0042",
    requestedAt: Date.UTC(2026, 10, 14, 10, 42),
    requestedBy: { id: "user-ana", name: "Ana Ruiz", email: "ana@acme.com" },
    subject: { kind: "user_id" as const, userId: "cust_3391", source: "settings" as const },
    reference: "DSR-2177",
    traceCount: 212,
    status: "done" as const,
    progressPercent: 100,
    finishedAt: Date.UTC(2026, 10, 14, 12, 51),
    projects: [{ id: "project-support", name: "support-agent" }],
  };
  return { reads: { listCalls: 0, listRefused: false }, DONE_REQUEST: doneRequest };
});

vi.mock("../../../behavior/trace-removal-api.ts", async () => {
  const { createApiFixture: fixture } = await import("@langwatch/test-harness/api-fixture");
  const query = (data: unknown, count?: () => void) => ({
    useQuery: (_input: unknown, options?: { enabled?: boolean }) => {
      if (options?.enabled === false) {
        return { data: undefined, isLoading: false, isSuccess: false, isError: false };
      }
      count?.();
      if (reads.listRefused) {
        return { data: undefined, isLoading: false, isSuccess: false, isError: true };
      }
      return {
        data,
        isLoading: false,
        isSuccess: true,
        isError: false,
        isFetching: false,
        refetch: vi.fn(),
      };
    },
  });
  return {
    traceRemovalApi: fixture({
      useUtils: () => ({
        traceRemoval: {
          listErasureRequests: { invalidate: vi.fn() },
          getErasureRequest: { invalidate: vi.fn() },
        },
      }),
      traceRemoval: fixture({
        listErasureRequests: query({ requests: [DONE_REQUEST] }, () => {
          reads.listCalls += 1;
        }),
        getErasureRequest: query(undefined),
        findTracesByUser: query(undefined),
        requestUserErasure: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
        retryErasure: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
      }),
    }),
  };
});

vi.mock("../../../../../behavior/trace-api.ts", async () => {
  const { createApiFixture: fixture } = await import("@langwatch/test-harness/api-fixture");
  return {
    api: fixture({
      organization: fixture({
        getScopeGraph: {
          useQuery: () => ({
            data: [
              {
                id: "org-acme",
                presenceEnabled: true,
                teams: [
                  {
                    id: "team-1",
                    projects: [
                      { id: "project-support", name: "support-agent", presenceEnabled: true },
                      { id: "project-triage", name: "triage", presenceEnabled: true },
                      { id: "project-content", name: "content", presenceEnabled: true },
                    ],
                  },
                ],
              },
            ],
          }),
        },
      }),
    }),
  };
});

const { default: DataDeletionScreen } = await import("../data-deletion.screen.tsx");

function hostFor({
  canRemove,
  organizationRole = "MEMBER",
}: {
  canRemove: boolean;
  organizationRole?: "ADMIN" | "MEMBER";
}): TraceHostApi {
  return createApiFixture<TraceHostApi>(
    {
      hasPermission: (permission: string) => (permission === "traces:delete" ? canRemove : true),
      organizationRole: () => organizationRole,
      isLoading: () => false,
      organization: () => ({ id: "org-acme", name: "ACME" }),
      route: () => ({ params: {}, query: {}, pathname: "/settings/data-deletion" }),
      setQuery: vi.fn(),
    },
    "TraceHostApi fixture",
  );
}

function renderPage({
  canRemove,
  organizationRole,
}: {
  canRemove: boolean;
  organizationRole?: "ADMIN" | "MEMBER";
}) {
  renderWithDesignSystem(
    <TraceHostProvider value={hostFor({ canRemove, organizationRole })}>
      <DataDeletionScreen />
    </TraceHostProvider>,
  );
}

afterEach(() => {
  cleanup();
  reads.listCalls = 0;
  reads.listRefused = false;
});

describe("given Ana, an admin, opens Settings, Data deletion", () => {
  it("offers to find a person's traces across all projects, and lists the requests", () => {
    renderPage({ canRemove: true });

    expect(screen.getByText("Delete a person's data")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("e.g. cust_8812")).toBeInTheDocument();
    expect(screen.getByText("All projects (3)")).toBeInTheDocument();
    expect(
      screen.getByText("Every GDPR erasure request in ACME, newest first."),
    ).toBeInTheDocument();
    expect(screen.getAllByTestId("erasure-request-row")).toHaveLength(1);
    expect(screen.getByText("DSR-2177")).toBeInTheDocument();
  });

  /** @scenario "Every remove dialog says removed traces stay on usage and the invoice" */
  it("says deleted traces stay on usage and the invoice", () => {
    renderPage({ canRemove: true });
    expect(screen.getByText(BILLING_LINE_PAGE)).toBeInTheDocument();
  });
});

describe("given Ben, a member, opens Settings, Data deletion", () => {
  /** @scenario "A member's Data deletion page asks them to ask an admin" */
  it("says only project admins can delete a person's data and shows no history", () => {
    reads.listRefused = true;
    renderPage({ canRemove: false });

    expect(screen.getByText("Only project admins can delete a person's data")).toBeInTheDocument();
    expect(screen.getByText(/Ask an admin of your organization/)).toBeInTheDocument();
    expect(screen.queryByText("Delete a person's data")).not.toBeInTheDocument();
    expect(screen.queryByTestId("erasure-request-row")).not.toBeInTheDocument();
  });
});

describe("given an admin whose current project is not one they may remove traces from", () => {
  it("opens the page for an organization admin without asking the server first", () => {
    renderPage({ canRemove: false, organizationRole: "ADMIN" });

    expect(screen.getByText("Delete a person's data")).toBeInTheDocument();
  });

  it("opens the page when the server answers for a project admin elsewhere in the organization", () => {
    renderPage({ canRemove: false });

    expect(screen.getByText("Delete a person's data")).toBeInTheDocument();
    expect(screen.getAllByTestId("erasure-request-row")).toHaveLength(1);
  });
});
