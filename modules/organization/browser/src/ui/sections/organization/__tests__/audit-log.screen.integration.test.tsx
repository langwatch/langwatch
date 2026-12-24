/**
 * @vitest-environment jsdom
 *
 * Audit-log screen: guards pre-filtered deep-links from widening to full history.
 * @see specs/audit-log/audit-log.feature
 */

import { AuditTrailDeniedError } from "@langwatch/organization-contract";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeOrganizationHost, renderWithOrganizationHost } from "../../../../testing.tsx";
import AuditLogScreen, { Forbidden } from "../audit-log.screen.tsx";

const { state } = vi.hoisted(() => ({
  state: {
    planType: "ENTERPRISE" as string,
    planLoading: false,
    auditLogs: [] as Record<string, unknown>[],
    totalCount: 0,
    isLoading: false,
    members: [] as Record<string, unknown>[],
    fetchPages: [] as { auditLogs: Record<string, unknown>[]; totalCount: number }[],
    fetchRejectsWith: void 0 as unknown,
    listError: void 0 as unknown,
  },
}));

const calls = vi.hoisted(() => ({
  listQuery: vi.fn(),
  exportFetch: vi.fn(),
}));

vi.mock("../../../../behavior/organization-api.ts", () => ({
  organizationApi: {
    useUtils: () => ({
      organization: {
        getAuditLogs: {
          fetch: async (input: unknown) => {
            calls.exportFetch(input);
            if (state.fetchRejectsWith) throw state.fetchRejectsWith;
            return state.fetchPages.shift() ?? { auditLogs: [], totalCount: state.totalCount };
          },
        },
      },
    }),
    organization: {
      getAuditLogs: {
        useQuery: (input: unknown) => {
          calls.listQuery(input);
          return {
            data: state.listError
              ? undefined
              : { auditLogs: state.auditLogs, totalCount: state.totalCount },
            isLoading: state.isLoading,
            error: state.listError ?? null,
          };
        },
      },
      getOrganizationWithMembersAndTheirTeams: {
        useQuery: () => ({ data: { members: state.members }, isLoading: false }),
      },
    },
  },
}));

/** The host answers the plan facts the screen gates on, from this file's state. */
function planHost(options: ConstructorParameters<typeof FakeOrganizationHost>[0] = {}) {
  return new FakeOrganizationHost({
    isEnterprise: state.planType === "ENTERPRISE",
    isPlanLoading: state.planLoading,
    ...options,
  });
}

function auditRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "audit-1",
    createdAt: new Date("2026-03-04T09:30:00.000Z"),
    userId: "u-1",
    organizationId: "org-1",
    projectId: "proj-1",
    action: "gateway.virtual_key.created",
    payload: null,
    ipAddress: "203.0.113.9",
    userAgent: "Mozilla/5.0",
    error: null,
    args: null,
    user: { id: "u-1", name: "Alice", email: "alice@example.com" },
    project: { id: "proj-1", name: "Web App" },
    source: "gateway",
    targetKind: "virtual_key",
    targetId: "vk_abcdefghijklmnopqrstuvwxyz",
    before: null,
    after: null,
    actorUserId: null,
    actorUser: null,
    channel: "app",
    apiKeyId: null,
    targetName: null,
    ...overrides,
  };
}

/** Opens the export dialog, picks how much to take, and exports. */
async function exportVia(range: string) {
  await userEvent.click(screen.getByRole("button", { name: /Export CSV/ }));
  await userEvent.click(await screen.findByText(range));
  await userEvent.click(screen.getByRole("button", { name: "Export" }));
}

beforeEach(() => {
  state.planType = "ENTERPRISE";
  state.planLoading = false;
  state.auditLogs = [];
  state.totalCount = 0;
  state.isLoading = false;
  state.members = [];
  state.fetchPages = [];
  state.fetchRejectsWith = void 0;
  state.listError = void 0;
  calls.listQuery.mockReset();
  calls.exportFetch.mockReset();
});

afterEach(() => cleanup());

describe("given an organization below the Enterprise plan", () => {
  describe("when the audit page is opened", () => {
    /**
     * @scenario A deployment below the plan is told what the audit trail would show
     * @scenario "Each Enterprise page names its feature in the shared lock"
     */
    it("says what the capability covers and leads a self-hosted admin to the License page", async () => {
      state.planType = "LAUNCH";
      renderWithOrganizationHost(<AuditLogScreen />, planHost());

      expect(screen.getByRole("heading", { name: "Audit log" })).toBeInTheDocument();
      expect(screen.getByText("Audit log is part of LangWatch Enterprise")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Activate a license" })).toHaveAttribute(
        "href",
        "/settings/license",
      );
      expect(screen.queryByRole("link", { name: "See plans" })).toBeNull();
    });

    /** @scenario A deployment below the plan is told what the audit trail would show */
    it("renders no table at all", () => {
      state.planType = "LAUNCH";
      state.auditLogs = [auditRow()];
      renderWithOrganizationHost(<AuditLogScreen />, planHost());

      expect(screen.queryByText("Timestamp")).not.toBeInTheDocument();
    });
  });
});

describe("given a member the route refuses for lack of auditLog:view", () => {
  describe("when the organization has no Enterprise license", () => {
    /** @scenario "A member whose role cannot open the audit log still sees the lock on a self-hosted install" */
    it("shows the lock with the ask-an-admin line instead of a missing permission page", () => {
      state.planType = "LAUNCH";
      renderWithOrganizationHost(
        <Forbidden permission="auditLog:view" />,
        planHost({ grants: new Set() }),
      );

      expect(screen.getByText("Audit log is part of LangWatch Enterprise")).toBeInTheDocument();
      expect(
        screen.getByText(/Ask an organization admin to activate a license\./),
      ).toBeInTheDocument();
      expect(screen.queryByRole("link")).toBeNull();
      expect(screen.queryByText(/Missing permission/)).toBeNull();
    });
  });

  describe("when the organization is on Enterprise", () => {
    /** @scenario "A member without permission to view the audit log on a licensed install is told what is missing" */
    it("names the missing permission", () => {
      renderWithOrganizationHost(
        <Forbidden permission="auditLog:view" />,
        planHost({ grants: new Set() }),
      );

      expect(screen.getByText("Missing permission: auditLog:view")).toBeInTheDocument();
    });
  });
});

describe("given a reader the audit-log read refuses", () => {
  describe("when the audit page is opened", () => {
    /** @scenario "A reader without the organization-wide grant is told who can see the audit log" */
    it("says only organization admins can see it, under the page header", () => {
      state.auditLogs = [auditRow()];
      state.listError = { data: { error: new AuditTrailDeniedError().serialize() } };
      renderWithOrganizationHost(<AuditLogScreen />, planHost());

      expect(screen.getByRole("heading", { name: "Audit log" })).toBeInTheDocument();
      expect(
        screen.getByText("Only organization admins can see the audit log"),
      ).toBeInTheDocument();
      expect(screen.queryByText("Timestamp")).not.toBeInTheDocument();
      expect(screen.queryByText("No audit logs found")).not.toBeInTheDocument();
    });
  });
});

describe("given an Enterprise organization with a mixed audit history", () => {
  describe("when the feed renders", () => {
    /** @scenario Settings audit page lists gateway and platform events together */
    it("marks the gateway entry as the gateway's and reads each action as a sentence", () => {
      state.auditLogs = [
        auditRow(),
        auditRow({
          id: "audit-2",
          action: "organization.member.add",
          source: "platform",
          targetKind: null,
          targetId: null,
          projectId: null,
        }),
      ];
      state.totalCount = 2;
      renderWithOrganizationHost(<AuditLogScreen />, planHost());

      const [gateway, platform] = screen.getAllByTestId("audit-log-entry");
      expect(within(gateway!).getByText("AI Gateway")).toBeInTheDocument();
      expect(within(platform!).getByText("Platform")).toBeInTheDocument();
      expect(within(gateway!).getByText("Alice")).toBeInTheDocument();
      expect(within(gateway!).getByText("Created virtual key")).toBeInTheDocument();
      expect(within(gateway!).getByTitle("vk_abcdefghijklmnopqrstuvwxyz")).toBeInTheDocument();
      expect(within(gateway!).getByText("Web App")).toBeInTheDocument();
      expect(within(platform!).getByText("Added member")).toBeInTheDocument();
    });

    /** @scenario Every entry says where it came from */
    it("shows the address on every entry and the browser in its detail", async () => {
      state.auditLogs = [
        auditRow({
          userAgent:
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36",
        }),
      ];
      state.totalCount = 1;
      renderWithOrganizationHost(<AuditLogScreen />, planHost());

      expect(screen.getByText("203.0.113.9")).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Details" }));
      expect(screen.getByText("Chrome 129 on macOS")).toBeInTheDocument();
    });

    /** @scenario "PP45b The page and the CSV say why details are missing" */
    it("says on the row and in its detail that a personal project's details are hidden", async () => {
      state.auditLogs = [auditRow({ detailsHidden: true })];
      state.totalCount = 1;
      renderWithOrganizationHost(<AuditLogScreen />, planHost());

      const entry = screen.getByTestId("audit-log-entry");
      expect(within(entry).getByText("Details hidden")).toBeInTheDocument();
      await userEvent.click(within(entry).getByRole("button", { name: "Details" }));

      const detail = screen.getByTestId("audit-log-detail");
      expect(
        within(detail).getByText(
          "This is a personal project. Its details, including any error, are shown only to its owner.",
        ),
      ).toBeInTheDocument();
    });

    /** @scenario "PP45b The page and the CSV say why details are missing" */
    it("says nothing of the kind on a row whose details are shown", async () => {
      state.auditLogs = [auditRow({ args: { name: "Support" } })];
      state.totalCount = 1;
      renderWithOrganizationHost(<AuditLogScreen />, planHost());

      await userEvent.click(screen.getByRole("button", { name: "Details" }));

      expect(screen.queryByText("Details hidden")).toBeNull();
      expect(screen.queryByText(/This is a personal project/)).toBeNull();
    });

    /** @scenario A change reads inline as its fields, old to new */
    it("summarises the change and the full diff in the detail it opens", async () => {
      state.auditLogs = [
        auditRow({ before: { baseUrl: "api.openai.com" }, after: { baseUrl: "llmsim.local" } }),
      ];
      state.totalCount = 1;
      renderWithOrganizationHost(<AuditLogScreen />, planHost());

      expect(screen.queryByTestId("audit-log-detail")).not.toBeInTheDocument();

      await userEvent.click(screen.getByRole("button", { name: "View diff" }));

      const detail = screen.getByTestId("audit-log-detail");
      expect(within(detail).getByText("base url")).toBeInTheDocument();
      expect(within(detail).getByTitle("api.openai.com")).toBeInTheDocument();
      expect(within(detail).getByTitle("llmsim.local")).toBeInTheDocument();
      expect(within(detail).getByText("Before")).toBeInTheDocument();
      expect(within(detail).getByText("After")).toBeInTheDocument();
      expect(within(detail).getByText("audit-1")).toBeInTheDocument();
    });

    /** @scenario A failed attempt reads as a failure */
    it("marks the row failed and carries the full error in its detail", async () => {
      state.auditLogs = [auditRow({ error: "FORBIDDEN: not allowed" })];
      state.totalCount = 1;
      renderWithOrganizationHost(<AuditLogScreen />, planHost());

      expect(within(screen.getByTestId("audit-log-entry")).getByText("Failed")).toBeInTheDocument();
      expect(screen.queryByTestId("audit-log-error")).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Details" }));
      expect(screen.getByTestId("audit-log-error")).toHaveTextContent("FORBIDDEN: not allowed");
    });

    /** @scenario "PP45d A failed action still reads as failed" */
    it("marks a row failed whose details, and so its error, are hidden", async () => {
      state.auditLogs = [auditRow({ detailsHidden: true, hasFailed: true })];
      state.totalCount = 1;
      renderWithOrganizationHost(<AuditLogScreen />, planHost());

      expect(within(screen.getByTestId("audit-log-entry")).getByText("Failed")).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Details" }));
      expect(screen.queryByTestId("audit-log-error")).not.toBeInTheDocument();
    });

    /** @scenario A burst of identical events by one actor reads as one row */
    it("folds three identical consecutive events into one entry marked 3 events", async () => {
      state.auditLogs = ["a", "b", "c"].map((id) => auditRow({ id }));
      state.totalCount = 3;
      renderWithOrganizationHost(<AuditLogScreen />, planHost());

      expect(screen.getAllByTestId("audit-log-entry")).toHaveLength(1);
      await userEvent.click(screen.getByRole("button", { name: "3 events" }));
      expect(screen.getAllByTestId("audit-log-occurrence")).toHaveLength(3);
    });

    /** @scenario An impersonated entry names the operator as well as the person */
    it("reads the operator as the person", () => {
      state.auditLogs = [
        auditRow({
          actorUserId: "op-1",
          actorUser: { id: "op-1", name: "Admin", email: "admin@example.com" },
        }),
      ];
      state.totalCount = 1;
      renderWithOrganizationHost(<AuditLogScreen />, planHost());

      const entry = screen.getByTestId("audit-log-entry");
      expect(within(entry).getByText("Admin")).toBeInTheDocument();
      expect(within(entry).getByText("as Alice")).toBeInTheDocument();
      expect(within(entry).getByLabelText("Impersonation")).toBeInTheDocument();
    });

    /** @scenario "LangWatch staff access reads as LangWatch Support with its approver and reason" */
    it("reads a staff access row as LangWatch Support, approver and reason in the detail", async () => {
      state.auditLogs = [
        auditRow({
          userId: null,
          user: null,
          actorUserId: "op-1",
          actorUser: { id: "op-1", name: "Olivia", email: "olivia@langwatch.ai" },
          action: "staffAccess.write",
          staffAccess: {
            principal: "LangWatch Support",
            reason: "fix the broken evaluator",
            approvedBy: { id: "op-1" },
          },
        }),
      ];
      state.totalCount = 1;
      renderWithOrganizationHost(<AuditLogScreen />, planHost());

      const entry = screen.getByTestId("audit-log-entry");
      expect(within(entry).getByText("LangWatch Support")).toBeInTheDocument();
      expect(within(entry).getByText("Approved by olivia@langwatch.ai")).toBeInTheDocument();
      expect(within(entry).getByText("Made a change as LangWatch staff")).toBeInTheDocument();

      await userEvent.click(within(entry).getByRole("button", { name: "Details" }));
      const detail = screen.getByTestId("audit-log-detail");
      expect(within(detail).getByText("Approved by")).toBeInTheDocument();
      expect(within(detail).getByText("fix the broken evaluator")).toBeInTheDocument();
    });

    /** @scenario "A revoked or expired staff access row names its approver, not whoever ended it" */
    it("names the approver and, separately, the operator who revoked the access", async () => {
      state.auditLogs = [
        auditRow({
          userId: "op-1",
          user: { id: "op-1", name: "Olivia", email: "olivia@langwatch.ai" },
          actorUserId: "op-2",
          actorUser: { id: "op-2", name: "Pedro", email: "pedro@langwatch.ai" },
          action: "staffAccess.revoked",
          staffAccess: {
            principal: "LangWatch Staff Read",
            reason: "check usage",
            approvedBy: { id: "op-1" },
            revokedBy: { id: "op-2" },
          },
        }),
      ];
      state.totalCount = 1;
      renderWithOrganizationHost(<AuditLogScreen />, planHost());

      const entry = screen.getByTestId("audit-log-entry");
      expect(within(entry).getByText("Approved by olivia@langwatch.ai")).toBeInTheDocument();
      await userEvent.click(within(entry).getByRole("button", { name: "Details" }));
      const detail = screen.getByTestId("audit-log-detail");
      expect(within(detail).getByText("Revoked by")).toBeInTheDocument();
      expect(within(detail).getByText("pedro@langwatch.ai")).toBeInTheDocument();
    });

    /** @scenario "An operator's impersonation reads in the customer's audit log" */
    it("names the operator who started an impersonation, with the reason", async () => {
      state.auditLogs = [
        auditRow({
          userId: "op-1",
          user: { id: "op-1", name: "Olivia", email: "olivia@langwatch.ai" },
          action: "admin/impersonate",
          args: { userIdToImpersonate: "u1", reason: "reproduce a bug report" },
        }),
      ];
      state.totalCount = 1;
      renderWithOrganizationHost(<AuditLogScreen />, planHost());

      const entry = screen.getByTestId("audit-log-entry");
      expect(within(entry).getByText("Olivia")).toBeInTheDocument();
      expect(within(entry).getByText("LangWatch operator")).toBeInTheDocument();
      expect(within(entry).getByText("Started impersonating a member")).toBeInTheDocument();

      await userEvent.click(within(entry).getByRole("button", { name: "Details" }));
      expect(
        within(screen.getByTestId("audit-log-detail")).getByText("reproduce a bug report"),
      ).toBeInTheDocument();
    });

    /** @scenario The feed reads by day */
    it("heads the entries with their day", () => {
      state.auditLogs = [auditRow({ createdAt: new Date() })];
      state.totalCount = 1;
      renderWithOrganizationHost(<AuditLogScreen />, planHost());

      expect(screen.getByRole("rowgroup", { name: "Today" })).toBeInTheDocument();
    });

    /** @scenario A row written by a system actor says so rather than naming nobody */
    it("names the system as the actor rather than reporting a failed lookup", () => {
      state.auditLogs = [auditRow({ userId: null, user: null })];
      state.totalCount = 1;
      renderWithOrganizationHost(<AuditLogScreen />, planHost());

      expect(screen.getByText("System")).toBeInTheDocument();
      expect(screen.queryByText("Unknown user")).not.toBeInTheDocument();
    });

    /** @scenario A row written by a system actor says so rather than naming nobody */
    it("says the user is not found when the row names one that no longer resolves", () => {
      state.auditLogs = [auditRow({ userId: "u-gone", user: null })];
      state.totalCount = 1;
      renderWithOrganizationHost(<AuditLogScreen />, planHost());

      expect(screen.getByText("Unknown user")).toBeInTheDocument();
    });
  });

  describe("when the history is empty", () => {
    /** @scenario An empty audit history says so */
    it("says so rather than rendering a headerless table", () => {
      renderWithOrganizationHost(<AuditLogScreen />, planHost());

      expect(screen.getByText("No audit logs found")).toBeInTheDocument();
    });
  });
});

describe("given a user search that names nobody in the organization", () => {
  it("lists no entries instead of every entry", () => {
    state.members = [{ userId: "u-1", user: { name: "Alice", email: "alice@example.com" } }];
    state.auditLogs = [auditRow()];
    state.totalCount = 1;

    renderWithOrganizationHost(
      <AuditLogScreen />,
      planHost({ query: { userSearch: "nobody@none.test" } }),
    );

    expect(screen.getByText("No audit logs found")).toBeInTheDocument();
  });
});

describe("given a reader working inside one project", () => {
  describe("when the audit page opens with no project in the address", () => {
    /** @scenario The audit table opens on the whole organization */
    it("reads the whole organization, so rows that belong to no project show", () => {
      renderWithOrganizationHost(<AuditLogScreen />, planHost({ scope: { projectId: "proj-1" } }));

      expect(calls.listQuery).toHaveBeenCalledWith(
        expect.objectContaining({ organizationId: "org-1", projectId: undefined }),
      );
    });
  });

  describe("when the address names a project", () => {
    /** @scenario The audit table opens on the whole organization */
    it("reads only that project", () => {
      renderWithOrganizationHost(
        <AuditLogScreen />,
        planHost({ scope: { projectId: "proj-1" }, query: { projectId: "proj-2" } }),
      );

      expect(calls.listQuery).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: "proj-2" }),
      );
    });
  });
});

describe("given a reader who arrived from a Virtual Key detail page", () => {
  const deepLinked = () =>
    planHost({
      query: { targetKind: "virtual_key", targetId: "vk_abcdefghijklmnopqrstuvwxyz" },
    });

  describe("when the page renders", () => {
    /** @scenario Deep-link from VK detail page lands pre-filtered */
    it("sends the target filter to the read", () => {
      renderWithOrganizationHost(<AuditLogScreen />, deepLinked());

      expect(calls.listQuery).toHaveBeenCalledWith(
        expect.objectContaining({
          targetKind: "virtual_key",
          targetId: "vk_abcdefghijklmnopqrstuvwxyz",
        }),
      );
    });

    /** @scenario Deep-link from VK detail page lands pre-filtered */
    it("shows a clearable chip naming the target", () => {
      renderWithOrganizationHost(<AuditLogScreen />, deepLinked());

      expect(screen.getByTitle("Clear target filter")).toBeInTheDocument();
    });

    /** @scenario A deep-linked reader is offered the way back to the resource */
    it("offers the way back to the resource", () => {
      renderWithOrganizationHost(<AuditLogScreen />, deepLinked());

      expect(screen.getByText("Virtual key")).toBeInTheDocument();
    });
  });

  describe("when the chip is cleared", () => {
    /** @scenario Deep-link from VK detail page lands pre-filtered */
    it("writes an address with both halves of the target gone", async () => {
      const host = deepLinked();
      renderWithOrganizationHost(<AuditLogScreen />, host);

      await userEvent.click(screen.getByTitle("Clear target filter"));

      expect(host.queries.at(-1)).toEqual({});
    });
  });
});

describe("given a reader exporting the audit trail", () => {
  describe("when the view is pre-filtered by a deep-link", () => {
    /**
     * THE PROPERTY THIS PAGE TURNS ON. An export that widened past the filters
     * on screen would hand a reviewer rows they did not ask for and did not
     * know they had.
     */
    /** @scenario An export is taken over exactly the filters on screen */
    it("asks for exactly the filters the table is reading with", async () => {
      const host = planHost({
        query: { targetKind: "budget", targetId: "b_1", actionFilter: "gateway." },
      });
      state.auditLogs = [auditRow()];
      state.totalCount = 1;
      state.fetchPages = [{ auditLogs: [auditRow()], totalCount: 1 }];
      renderWithOrganizationHost(<AuditLogScreen />, host);

      await exportVia("Current view (filters as shown)");

      await waitFor(() => expect(calls.exportFetch).toHaveBeenCalled());
      expect(calls.exportFetch).toHaveBeenCalledWith(
        expect.objectContaining({
          targetKind: "budget",
          targetId: "b_1",
          action: "gateway.",
        }),
      );
    });
  });

  describe("when the reader asks for the whole history", () => {
    /** @scenario An export asks how much history to take, keeping every other filter */
    it("reads from the first row, keeping every other filter", async () => {
      const host = planHost({ query: { actionFilter: "gateway." } });
      state.auditLogs = [auditRow()];
      state.totalCount = 1;
      state.fetchPages = [{ auditLogs: [auditRow()], totalCount: 1 }];
      renderWithOrganizationHost(<AuditLogScreen />, host);

      await userEvent.click(screen.getByRole("button", { name: /Export CSV/ }));
      expect(
        await screen.findByText(/apply to every option: action gateway\./),
      ).toBeInTheDocument();
      await userEvent.click(screen.getByText("All time"));
      await userEvent.click(screen.getByRole("button", { name: "Export" }));

      await waitFor(() => expect(calls.exportFetch).toHaveBeenCalled());
      expect(calls.exportFetch).toHaveBeenCalledWith(
        expect.objectContaining({ startDate: 0, action: "gateway." }),
      );
    });
  });

  describe("when the report is ready", () => {
    /** @scenario An exported report carries the same columns the table shows */
    it("hands the application a dated CSV rather than reaching for the browser", async () => {
      state.auditLogs = [auditRow()];
      state.totalCount = 1;
      state.fetchPages = [{ auditLogs: [auditRow()], totalCount: 1 }];
      const { host } = renderWithOrganizationHost(<AuditLogScreen />, planHost());

      await exportVia("Current view (filters as shown)");

      await waitFor(() => expect(host.downloads).toHaveLength(1));
      const file = host.downloads[0]!;
      expect(file.fileName).toMatch(/^audit_logs_\d{4}-\d{2}-\d{2}\.csv$/);
      expect(file.mediaType).toBe("text/csv");
      expect(file.contents).toContain("Timestamp");
      expect(file.contents).toContain("gateway.virtual_key.created");
    });
  });

  describe("when the history spans more than one batch", () => {
    /** @scenario An export walks the whole filtered history, not just the first batch */
    it("walks every page before handing the file over", async () => {
      state.auditLogs = [auditRow()];
      state.totalCount = 1;
      state.fetchPages = [
        { auditLogs: [auditRow({ id: "a-1" })], totalCount: 7000 },
        { auditLogs: [auditRow({ id: "a-2" })], totalCount: 7000 },
      ];
      const { host } = renderWithOrganizationHost(<AuditLogScreen />, planHost());

      await exportVia("Current view (filters as shown)");

      await waitFor(() => expect(host.downloads).toHaveLength(1));
      expect(calls.exportFetch).toHaveBeenCalledTimes(2);
      expect(calls.exportFetch).toHaveBeenLastCalledWith(
        expect.objectContaining({ pageOffset: 5000 }),
      );
    });
  });

  describe("when the export fails", () => {
    /**
     * The platform page logged this to the console and left the reader looking
     * at a button that had visibly done nothing.
     */
    /** @scenario An export that fails tells the reader rather than the console */
    it("tells the reader rather than failing silently", async () => {
      state.auditLogs = [auditRow()];
      state.totalCount = 1;
      state.fetchRejectsWith = new Error("boom");
      const { host } = renderWithOrganizationHost(<AuditLogScreen />, planHost());

      await exportVia("Current view (filters as shown)");

      await waitFor(() => expect(host.failures).toHaveLength(1));
      expect(host.failures[0]?.fallbackTitle).toBe("Couldn't export the audit log");
      expect(host.downloads).toHaveLength(0);
    });
  });
});

describe("given a reader narrowing the table", () => {
  describe("when a user is searched for", () => {
    /** @scenario The user search resolves a typed name or address to one actor */
    it("sends the matched member's id rather than the typed string", async () => {
      state.members = [
        { userId: "u-9", user: { id: "u-9", name: "Alice Doe", email: "alice@example.com" } },
      ];
      renderWithOrganizationHost(<AuditLogScreen />, planHost());

      await userEvent.type(screen.getByLabelText("Search by User"), "alice");

      await waitFor(() =>
        expect(calls.listQuery).toHaveBeenLastCalledWith(
          expect.objectContaining({ userId: "u-9" }),
        ),
      );
    });
  });

  describe("when a project is picked", () => {
    /** @scenario Changing a filter returns the table to its first page */
    it("writes the project into the address and returns to the first page", async () => {
      const host = planHost({ query: { pageOffset: "50" } });
      renderWithOrganizationHost(<AuditLogScreen />, host);

      await userEvent.click(
        within(screen.getByTestId("audit-project-filter")).getByRole("combobox"),
      );
      await userEvent.click(await screen.findByRole("option", { name: /Batch/ }));

      expect(host.queries.at(-1)).toMatchObject({ projectId: "proj-2", pageOffset: "0" });
    });
  });
});

describe("given an organization with personal workspaces", () => {
  describe("when the project filter opens", () => {
    /** @scenario Changing a filter returns the table to its first page */
    it("gathers personal workspaces under one group, named for their owners", async () => {
      const personalTeam = {
        id: "team-p",
        name: "Personal",
        slug: "personal-u-9",
        isPersonal: true,
        ownerUserId: "u-9",
        projects: [{ id: "proj-p", name: "Personal Workspace", slug: "personal-u-9" }],
      };
      const engineering = {
        id: "team-1",
        name: "Engineering",
        slug: "engineering",
        projects: [{ id: "proj-1", name: "Web App", slug: "web-app" }],
      };
      const organization = { id: "org-1", name: "Acme", teams: [engineering, personalTeam] };
      state.members = [{ userId: "u-9", user: { id: "u-9", name: "Bo Owner", email: null } }];
      const host = planHost({ organization });
      renderWithOrganizationHost(<AuditLogScreen />, host);

      await userEvent.click(
        within(screen.getByTestId("audit-project-filter")).getByRole("combobox"),
      );

      expect(await screen.findByText("Personal workspaces")).toBeInTheDocument();
      await userEvent.click(screen.getByRole("option", { name: /Bo Owner's workspace/ }));
      expect(host.queries.at(-1)).toMatchObject({ projectId: "proj-p" });
    });
  });
});

describe("given more rows than one page holds", () => {
  describe("when the reader steps forward", () => {
    /** @scenario The audit table pages by offsets carried in the address */
    it("writes the next offset into the address", async () => {
      state.auditLogs = [auditRow()];
      state.totalCount = 120;
      const host = planHost();
      renderWithOrganizationHost(<AuditLogScreen />, host);

      await userEvent.click(screen.getByRole("button", { name: "Go to next page" }));

      expect(host.queries.at(-1)).toMatchObject({ pageOffset: "25" });
    });
  });
});

describe("given the reader switches organization without leaving the audit page", () => {
  describe("when the page re-renders under the new organization", () => {
    /** @scenario The audit page re-reads the whole trail after an organization switch */
    it("reads the whole new organization rather than the project it was filtered by", () => {
      state.auditLogs = [auditRow()];
      state.totalCount = 1;
      const { rerenderWithHost } = renderWithOrganizationHost(
        <AuditLogScreen />,
        planHost({
          scope: { organizationId: "org-1", projectId: "proj-1" },
          query: { projectId: "proj-1" },
        }),
      );

      expect(calls.listQuery).toHaveBeenLastCalledWith(
        expect.objectContaining({ organizationId: "org-1", projectId: "proj-1" }),
      );

      rerenderWithHost(planHost({ scope: { organizationId: "org-2", projectId: void 0 } }));

      expect(calls.listQuery).toHaveBeenLastCalledWith(
        expect.objectContaining({ organizationId: "org-2", projectId: void 0 }),
      );
    });

    /** @scenario The audit page re-reads the whole trail after an organization switch */
    it("exports the whole new organization, not the project the filter named", async () => {
      state.auditLogs = [auditRow()];
      state.totalCount = 1;
      state.fetchPages = [{ auditLogs: [auditRow()], totalCount: 1 }];
      const { rerenderWithHost } = renderWithOrganizationHost(
        <AuditLogScreen />,
        planHost({
          scope: { organizationId: "org-1", projectId: "proj-1" },
          query: { projectId: "proj-1" },
        }),
      );

      rerenderWithHost(planHost({ scope: { organizationId: "org-2", projectId: void 0 } }));
      await exportVia("Current view (filters as shown)");

      await waitFor(() => expect(calls.exportFetch).toHaveBeenCalled());
      expect(calls.exportFetch).toHaveBeenCalledWith(
        expect.objectContaining({ organizationId: "org-2", projectId: void 0 }),
      );
    });
  });

  describe("when they switch back to the organization they started in", () => {
    /** @scenario The audit page re-reads the whole trail after an organization switch */
    it("leaves the old project forgotten rather than reviving it", () => {
      state.auditLogs = [auditRow()];
      state.totalCount = 1;
      const { rerenderWithHost } = renderWithOrganizationHost(
        <AuditLogScreen />,
        planHost({
          scope: { organizationId: "org-1", projectId: "proj-1" },
          query: { projectId: "proj-1" },
        }),
      );

      rerenderWithHost(planHost({ scope: { organizationId: "org-2", projectId: void 0 } }));
      rerenderWithHost(planHost({ scope: { organizationId: "org-1", projectId: void 0 } }));

      expect(calls.listQuery).toHaveBeenLastCalledWith(
        expect.objectContaining({ organizationId: "org-1", projectId: void 0 }),
      );
    });
  });
});
