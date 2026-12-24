/**
 * @vitest-environment jsdom
 * The shell while the organization's Dashboards flag fails to read, over the real query layer.
 * @see modules/dashboard/specs/dashboards-organization-area.feature
 */

import { MAX_QUERY_RETRIES } from "@langwatch/browser-host/query-retry";
import { createUiQueryClient } from "@langwatch/browser/query-client";
import { answeringUiTransport, UiProcedureRefusal } from "@langwatch/browser/testing-transport";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { navigationApi } from "../../../behavior/navigation-api.ts";
import { WithStubNavigationHost } from "../../../testing.tsx";
import { NavigationShell } from "../navigation-shell.tsx";

const team = {
  id: "team_1",
  name: "Core",
  isPersonal: false,
  ownerUserId: null,
  members: [{ userId: "user_1" }],
  projects: [{ id: "project_1", slug: "demo", name: "Demo", isPersonal: false }],
};
const organization = { id: "org_1", name: "ACME", teams: [team] };

const DASHBOARDS_ON = { enabledByOrganizationId: { org_1: true } };
const FLAG_READ = "featureFlag.isEnabledForEachOrganization";

const fails = () => Promise.reject(new UiProcedureRefusal("internal_error", 500));
const refuses = () => Promise.reject(new UiProcedureRefusal("forbidden", 403));
const answersOn = (): Promise<unknown> => Promise.resolve(DASHBOARDS_ON);

/** What the network answers the organization's flag read with now. */
let answerFlagRead: () => Promise<unknown> = answersOn;
const flagReads = vi.fn();
const replace = vi.fn();

const OTHER_ANSWERS: Readonly<Record<string, unknown>> = {
  "annotation.getPendingItemsCount": { count: 0 },
  "limits.getUsage": {
    activePlan: { free: true, maxMessagesPerMonth: 10_000 },
    currentMonthMessagesCount: 100,
    currentMonthCost: 0,
    maxMonthlyUsageLimit: 0,
  },
  "user.getSsoStatus": {},
  "workflow.hasStandalone": true,
};

const asksForDashboards = (input: unknown) =>
  JSON.stringify(input).includes('"release_dashboards"');

const transport = answeringUiTransport(({ path, input }) => {
  if (path !== FLAG_READ) return Promise.resolve(OTHER_ANSWERS[path] ?? null);
  if (!asksForDashboards(input)) return Promise.resolve({ enabledByOrganizationId: {} });
  flagReads();
  return answerFlagRead();
});

function openShellAt(pathname: string) {
  const queryClient = createUiQueryClient({ onMutationError: () => void 0 });
  // The browser's own retries, without their waits.
  const { queries } = queryClient.getDefaultOptions();
  queryClient.setDefaultOptions({ queries: { ...queries, retryDelay: 0 } });
  const shell = (
    <navigationApi.Provider client={transport} queryClient={queryClient}>
      <WithStubNavigationHost
        readings={{
          isLoading: false,
          organization,
          organizations: [organization],
          project: team.projects[0],
          team,
          openableTeams: [team],
          currentUser: { id: "user_1", name: "Ada", email: "ada@acme.test", image: null },
          pathname,
          permissions: ["organization:view", "analytics:view"],
          flags: { release_dashboards: { enabled: true, isLoading: false } },
          commandBar: { shortcut: "⌘K", open: () => void 0, trigger: null },
          notFound: <div data-testid="not-found" />,
          waiting: <div data-testid="waiting" />,
        }}
        actions={{ replace }}
      >
        <NavigationShell>
          <div data-testid="page-body" />
        </NavigationShell>
      </WithStubNavigationHost>
    </navigationApi.Provider>
  );
  const opened = renderWithDesignSystem(shell);
  const readAgain = () =>
    act(() => queryClient.refetchQueries({ queryKey: [FLAG_READ.split(".")], type: "active" }));
  /** Mounts a new shell over the reads the last one left behind. */
  const reopen = () => {
    opened.unmount();
    renderWithDesignSystem(shell);
  };
  return { readAgain, reopen };
}

const failureTitle = () => screen.findByRole("heading", { name: "Couldn't load Dashboards" });

beforeEach(() => {
  answerFlagRead = answersOn;
  flagReads.mockReset();
  replace.mockReset();
  localStorage.clear();
});

afterEach(cleanup);

describe("a Dashboards address whose organization flag cannot be read", () => {
  describe("when the first read fails", () => {
    /** @scenario "A failed first read of the organization's Dashboards offers another try" */
    it.each(["/dashboards", "/dashboards/board_1"])(
      "says so at %s with another try, forwarding nowhere",
      async (pathname) => {
        answerFlagRead = fails;
        openShellAt(pathname);

        expect(await failureTitle()).toBeVisible();
        expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
        expect(screen.queryByTestId("not-found")).toBeNull();
        expect(screen.queryByTestId("page-body")).toBeNull();
        expect(replace).not.toHaveBeenCalled();
      },
    );

    /** @scenario "A failed first read of the organization's Dashboards offers another try" */
    it.each(["/dashboards", "/dashboards/board_1"])(
      "keeps the menu around the message at %s, without asking again",
      async (pathname) => {
        answerFlagRead = fails;
        openShellAt(pathname);
        await failureTitle();

        expect(screen.getByRole("button", { name: "Switch product" })).toBeVisible();
        expect(screen.getByRole("link", { name: "All dashboards" })).toBeVisible();
        expect(screen.getByTestId("sidebar-bottom-block")).toBeVisible();
        // Long enough for a read the menu's own mount would have sent.
        await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
        // The first read and its retries, and nothing more.
        expect(flagReads).toHaveBeenCalledTimes(1 + MAX_QUERY_RETRIES);
        expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
      },
    );

    /** @scenario "A failed first read of the organization's Dashboards offers another try" */
    it("says what could not be checked, and not that we were notified", async () => {
      answerFlagRead = fails;
      openShellAt("/dashboards");
      await failureTitle();

      expect(
        screen.getByText(
          "We couldn't check whether your organization has Dashboards. Try again in a moment.",
        ),
      ).toBeVisible();
      expect(screen.queryByText(/notified/i)).toBeNull();
    });

    /** @scenario "A failed first read of the organization's Dashboards offers another try" */
    it("keeps the message while Try again reads, then opens the page", async () => {
      answerFlagRead = fails;
      openShellAt("/dashboards");
      await failureTitle();
      const readsBefore = flagReads.mock.calls.length;
      let release: (answer: unknown) => void = () => void 0;
      answerFlagRead = () =>
        new Promise((resolve) => {
          release = resolve;
        });

      await userEvent.click(screen.getByRole("button", { name: "Try again" }));

      await waitFor(() => expect(flagReads).toHaveBeenCalledTimes(readsBefore + 1));
      expect(await failureTitle()).toBeVisible();
      expect(screen.getByTestId("retry-dashboards")).toBeDisabled();

      release(DASHBOARDS_ON);

      expect(await screen.findByTestId("page-body")).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Couldn't load Dashboards" })).toBeNull();
      expect(replace).not.toHaveBeenCalled();
    });

    /** @scenario "A failed first read of the organization's Dashboards offers another try" */
    it("opens the page once a later read answers, with nobody pressing the button", async () => {
      answerFlagRead = fails;
      const { readAgain } = openShellAt("/dashboards");
      await failureTitle();
      answerFlagRead = answersOn;

      await readAgain();

      expect(await screen.findByTestId("page-body")).toBeInTheDocument();
    });
  });

  describe("when the page is open and a refetch fails", () => {
    /** @scenario "A failed refetch leaves the Dashboards page I have open" */
    it("keeps the page mounted, and Dashboards in the switcher and the sidebar", async () => {
      const { readAgain } = openShellAt("/dashboards");
      const page = await screen.findByTestId("page-body");
      const readsBefore = flagReads.mock.calls.length;
      answerFlagRead = fails;

      await readAgain();

      expect(flagReads.mock.calls.length).toBeGreaterThan(readsBefore);
      expect(screen.getByTestId("page-body")).toBe(page);
      expect(screen.getByRole("button", { name: "Switch product" })).toHaveTextContent(
        "Dashboards",
      );
      expect(screen.getByRole("link", { name: "All dashboards" })).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Couldn't load Dashboards" })).toBeNull();
    });
  });

  describe("when the server refuses the read", () => {
    /** @scenario "A refused read of the organization's Dashboards counts as off" */
    it("forwards /dashboards to the reader's project", async () => {
      answerFlagRead = refuses;
      openShellAt("/dashboards");

      await waitFor(() => expect(replace).toHaveBeenCalledWith("/demo"));
      expect(screen.queryByRole("heading", { name: "Couldn't load Dashboards" })).toBeNull();
    });

    /** @scenario "A refused read of the organization's Dashboards counts as off" */
    it("answers not-found at a board's address", async () => {
      answerFlagRead = refuses;
      openShellAt("/dashboards/board_1");

      expect(await screen.findByTestId("not-found")).toBeInTheDocument();
      expect(replace).not.toHaveBeenCalled();
    });

    /** @scenario "A refused read of the organization's Dashboards counts as off" */
    it("waits, with no failure shown, while a newly opened shell reads again", async () => {
      answerFlagRead = refuses;
      const { reopen } = openShellAt("/dashboards/board_1");
      await screen.findByTestId("not-found");
      const readsBefore = flagReads.mock.calls.length;
      let refuse: () => void = () => void 0;
      answerFlagRead = () =>
        new Promise((_resolve, reject) => {
          refuse = () => reject(new UiProcedureRefusal("forbidden", 403));
        });

      reopen();

      await waitFor(() => expect(flagReads).toHaveBeenCalledTimes(readsBefore + 1));
      expect(screen.getByTestId("waiting")).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Couldn't load Dashboards" })).toBeNull();

      refuse();

      expect(await screen.findByTestId("not-found")).toBeInTheDocument();
    });
  });
});
