/**
 * Settings, Data deletion: an admin finds a person's traces and sees the history; a member is
 * told to ask an admin and sees no history. The reads run on the real tRPC clients over a fetch
 * the test answers. Spec: modules/trace/specs/trace-removal.feature
 * @vitest-environment jsdom
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { erasureRequestListSchema } from "@langwatch/trace-contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { httpLink } from "@trpc/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { traceApi, traceRemovalApi } from "../../../../../behavior/trace-api.ts";
import { type TraceHostApi, TraceHostProvider } from "../../../../../behavior/trace-host.ts";
import { BILLING_LINE_PAGE, KEPT_AFTER_DELETION_LINE } from "../../../model/removal-copy.ts";
import DataDeletionScreen from "../data-deletion.screen.tsx";

const TRPC_URL = "http://ui.test/api/trpc";
const LIST = "traceRemoval.listErasureRequests";
const DETAIL = "traceRemoval.getErasureRequest";
const SCOPE_GRAPH = "organization.getScopeGraph";

const REQUESTS = erasureRequestListSchema.parse({
  requests: [
    {
      id: "erasure_000000abcd0042",
      requestedAt: Date.UTC(2026, 10, 14, 10, 42),
      requestedBy: { id: "user-ana", name: "Ana Ruiz", email: "ana@acme.com" },
      subject: { kind: "user_id", userId: "cust_3391", source: "settings" },
      reference: "DSR-2177",
      traceCount: 212,
      filedTraceCount: 212,
      erasedTraceCount: 212,
      status: "done",
      progressPercent: 100,
      finishedAt: Date.UTC(2026, 10, 14, 12, 51),
      projects: [{ id: "project-support", name: "support-agent" }],
    },
  ],
});

const ORGANIZATIONS = [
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
];

const answered = (data: unknown) => Response.json({ result: { data } });
const forbidden = () =>
  Response.json(
    { error: { message: "forbidden", code: -32003, data: { code: "FORBIDDEN", httpStatus: 403 } } },
    { status: 403 },
  );

/** The server as the page reaches it, and the procedure and input of each call it received. */
function server({
  list,
  detail = { ...REQUESTS.requests[0], timeline: [] },
}: {
  list: () => Response | Promise<Response>;
  detail?: unknown;
}) {
  const calls: { path: string; input: unknown }[] = [];
  const answers: Record<string, () => Response | Promise<Response>> = {
    [LIST]: list,
    [DETAIL]: () => answered(detail),
    [SCOPE_GRAPH]: () => answered(ORGANIZATIONS),
  };
  const fetch: typeof globalThis.fetch = async (request) => {
    const url = new URL(request instanceof Request ? request.url : String(request));
    const path = url.pathname.slice(new URL(TRPC_URL).pathname.length + 1);
    calls.push({ path, input: JSON.parse(url.searchParams.get("input") ?? "null") });
    const answer = answers[path];
    if (!answer) throw new Error(`the page called ${path}, which this test does not answer`);
    return answer();
  };
  return { calls, links: [httpLink({ url: TRPC_URL, fetch })] };
}

type Reader = {
  canRemove: boolean;
  organizationRole?: "ADMIN" | "MEMBER";
  /** The request whose record the address opens. */
  openRequestId?: string;
};

function hostFor({ canRemove, organizationRole = "MEMBER", openRequestId }: Reader): TraceHostApi {
  return createApiFixture<TraceHostApi>(
    {
      hasPermission: (permission: string) => (permission === "traces:delete" ? canRemove : true),
      organizationRole: () => organizationRole,
      isLoading: () => false,
      organization: () => ({ id: "org-acme", name: "ACME" }),
      route: () => ({
        params: {},
        query: openRequestId ? { request: openRequestId } : {},
        pathname: "/settings/data-deletion",
      }),
      setQuery: vi.fn(),
    },
    "TraceHostApi fixture",
  );
}

function renderPage({
  list = () => answered(REQUESTS),
  detail,
  ...reader
}: Reader & {
  list?: () => Response | Promise<Response>;
  detail?: unknown;
}) {
  const { calls, links } = server({ list, ...(detail !== undefined && { detail }) });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderWithDesignSystem(
    <traceApi.Provider client={traceApi.createClient({ links })} queryClient={queryClient}>
      <traceRemovalApi.Provider
        client={traceRemovalApi.createClient({ links })}
        queryClient={queryClient}
      >
        <QueryClientProvider client={queryClient}>
          <TraceHostProvider value={hostFor(reader)}>
            <DataDeletionScreen />
          </TraceHostProvider>
        </QueryClientProvider>
      </traceRemovalApi.Provider>
    </traceApi.Provider>,
  );
  return { calls };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("given Ana, an admin, opens Settings, Data deletion", () => {
  it("offers to find a person's traces across all projects, and lists the requests", async () => {
    const { calls } = renderPage({ canRemove: true });

    expect(await screen.findByText("DSR-2177")).toBeInTheDocument();
    expect(screen.getAllByTestId("erasure-request-row")).toHaveLength(1);
    expect(screen.getByText("Delete a person's data")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("e.g. cust_8812")).toBeInTheDocument();
    expect(await screen.findByText("All projects (3)")).toBeInTheDocument();
    expect(
      screen.getByText("Every GDPR erasure request in ACME, newest first."),
    ).toBeInTheDocument();
    expect(calls).toContainEqual({ path: LIST, input: { organizationId: "org-acme" } });
  });

  /** @scenario "Every remove dialog says removed traces stay on usage and the invoice" */
  it("says deleted traces stay on usage and the invoice", async () => {
    renderPage({ canRemove: true });

    expect(await screen.findByText(BILLING_LINE_PAGE)).toBeInTheDocument();
  });
});

describe("given a request filed with 5 traces of which 3 are erased so far", () => {
  const erasing = {
    ...REQUESTS.requests[0],
    id: "erasure_000000abcd0043",
    traceCount: 5,
    filedTraceCount: 5,
    erasedTraceCount: 3,
    status: "erasing",
    progressPercent: 60,
    finishedAt: null,
  };

  /** @scenario "The record of a request names how many traces were filed and how many were erased" */
  it("reads 3 of 5 erased in the history, and 5 filed and 3 erased on the record", async () => {
    renderPage({
      canRemove: true,
      openRequestId: erasing.id,
      list: () => answered({ requests: [erasing] }),
      detail: { ...erasing, timeline: [] },
    });

    const row = within(await screen.findByTestId("erasure-request-row"));
    expect(row.getByText("3 of 5 erased")).toBeInTheDocument();
    const record = within(await screen.findByRole("dialog"));
    expect(record.getByText("Traces filed").nextElementSibling).toHaveTextContent(/^5$/);
    expect(record.getByText("Traces erased").nextElementSibling).toHaveTextContent(/^3$/);
  });

  /** @scenario "A request filed before the filed count was recorded shows only what is known" */
  it("reads 3 erased in the history, and Not recorded for traces filed on the record and in the CSV", async () => {
    const saved: Blob[] = [];
    Object.assign(URL, {
      createObjectURL: (blob: Blob) => `blob:${saved.push(blob)}`,
      revokeObjectURL: () => void 0,
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => void 0);
    const older = { ...erasing, filedTraceCount: null };
    renderPage({
      canRemove: true,
      openRequestId: older.id,
      list: () => answered({ requests: [older] }),
      detail: { ...older, timeline: [] },
    });

    const row = within(await screen.findByTestId("erasure-request-row"));
    expect(row.getByText("3 erased")).toBeInTheDocument();
    const record = within(await screen.findByRole("dialog"));
    expect(record.getByText("Traces filed").nextElementSibling).toHaveTextContent(/^Not recorded$/);
    await userEvent.click(record.getByRole("button", { name: "CSV" }));
    expect(await saved[0]?.text()).toMatch(/Traces filed,Not recorded/);
  });
});

describe("given a deletion leaves the user ID in a budget per end user", () => {
  /** @scenario "The page, the record and its downloads say what a deletion keeps" */
  it("says so on the page, on the record, in the CSV and in the PDF", async () => {
    const saved: Blob[] = [];
    const printed: string[] = [];
    Object.assign(URL, {
      createObjectURL: (blob: Blob) => `blob:${saved.push(blob)}`,
      revokeObjectURL: () => void 0,
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => void 0);
    const page = document.body.appendChild(document.createElement("iframe")).contentWindow;
    if (!page) throw new Error("the test browser opened no page to print");
    vi.spyOn(page.document, "write").mockImplementation((html) => void printed.push(String(html)));
    vi.spyOn(page, "focus").mockImplementation(() => void 0);
    vi.spyOn(page, "print").mockImplementation(() => void 0);
    vi.spyOn(window, "open").mockReturnValue(page);
    renderPage({ canRemove: true, openRequestId: REQUESTS.requests[0]?.id ?? "" });

    expect(await screen.findByTestId("removal-kept-line")).toHaveTextContent(
      KEPT_AFTER_DELETION_LINE,
    );
    const note = within(await screen.findByTestId("erasure-kept-note"));
    expect(note.getByText(KEPT_AFTER_DELETION_LINE)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "CSV" }));
    expect(await saved[0]?.text()).toContain(KEPT_AFTER_DELETION_LINE);
    await userEvent.click(screen.getByRole("button", { name: "Download PDF" }));
    const pdf = new DOMParser().parseFromString(printed.join(""), "text/html");
    expect(pdf.body.textContent).toContain(KEPT_AFTER_DELETION_LINE);
  });
});

describe("given Ben, a member, opens Settings, Data deletion", () => {
  /** @scenario "A member's Data deletion page asks them to ask an admin" */
  it("says only project admins can delete a person's data and shows no history", async () => {
    renderPage({ canRemove: false, list: forbidden });

    expect(
      await screen.findByText("Only project admins can delete a person's data"),
    ).toBeInTheDocument();
    expect(screen.getByText(/Ask an admin of your organization/)).toBeInTheDocument();
    expect(screen.queryByText("Delete a person's data")).not.toBeInTheDocument();
    expect(screen.queryByTestId("erasure-request-row")).not.toBeInTheDocument();
  });
});

describe("given an admin whose current project is not one they may remove traces from", () => {
  it("opens the page for an organization admin before the server answers", () => {
    renderPage({
      canRemove: false,
      organizationRole: "ADMIN",
      list: () => new Promise<Response>(() => void 0),
    });

    expect(screen.getByText("Delete a person's data")).toBeInTheDocument();
  });

  it("opens the page once the server answers for a project admin elsewhere in the organization", async () => {
    renderPage({ canRemove: false });
    expect(screen.queryByText("Delete a person's data")).not.toBeInTheDocument();

    expect(await screen.findByText("Delete a person's data")).toBeInTheDocument();
    expect(await screen.findAllByTestId("erasure-request-row")).toHaveLength(1);
  });
});
