/**
 * @vitest-environment jsdom
 * Personal Sessions table: rows, empty state, search/period/sort/page filtering,
 * and replay with terminal view; tRPC proxy mocked. The replay itself only
 * writes the drawer's address — nothing here reaches into trace-web's store.
 * @see specs/coding-agent/sessions-screen.feature
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { queryImpls, utils } = vi.hoisted(() => ({
  queryImpls: {} as Record<string, (input: unknown) => unknown>,
  utils: {
    traces: {
      conversationContext: { fetch: vi.fn(), prefetch: vi.fn() },
    },
    codingAgents: {
      lastTurn: { fetch: vi.fn(), prefetch: vi.fn() },
    },
  },
}));

vi.mock("../behavior/coding-agent-api.ts", () => {
  const defaultQuery = () => ({
    data: undefined,
    isLoading: false,
    isError: false,
    isFetched: true,
  });
  const hooksFor = (path: string): Map<string, unknown> => {
    const useQuery = (input: unknown) => (queryImpls[path] ?? defaultQuery)(input);
    const hooks = new Map<string, unknown>([
      ["useQuery", useQuery],
      ["useInfiniteQuery", useQuery],
    ]);
    // The imperative side of the same client, which the table uses to look a
    // session's turns up on demand rather than on render.
    if (path === "") hooks.set("useUtils", () => utils);
    return hooks;
  };
  const makeNode = (path: string): unknown => {
    const hooks = hooksFor(path);
    return new Proxy(
      {},
      {
        get: (_target, prop) =>
          typeof prop === "string"
            ? (hooks.get(prop) ?? makeNode(path ? `${path}.${prop}` : prop))
            : undefined,
      },
    );
  };
  return { codingAgentApi: makeNode("") };
});

import {
  codingAgentHostWrapper,
  fakeCodingAgentActivityHost,
  type FakeCodingAgentActivityHost,
} from "../testing.tsx";
import { SessionsTable } from "../ui/sections/sessions-table.tsx";

/** A fixed moment the fixtures hang off, well outside any relative preset. */
const LONG_AGO = Date.parse("2026-07-01T09:00:00Z");

const DAY_MS = 24 * 60 * 60 * 1000;

function pinSessions(data: unknown) {
  queryImpls["codingAgents.sessionsList"] = () => ({
    data,
    isLoading: false,
    isError: false,
    isFetched: true,
  });
}

/** One session row, filled in around whatever a case pins. */
function sessionRow(over: Record<string, unknown> = {}) {
  return {
    tenantId: "proj-personal",
    projectName: "Personal",
    sessionId: "session-1",
    title: "Link sessions to pull requests",
    agent: "claude_code",
    agentVersion: "2.0.1",
    repositoryHost: "github.com",
    repositoryOwner: "acme",
    repositoryName: "widgets",
    gitBranch: "feat/git-context",
    gitBranches: ["feat/git-context"],
    startedAtMs: LONG_AGO,
    lastEventOccurredAtMs: LONG_AGO,
    inputTokens: 1_000,
    outputTokens: 2_000,
    cacheReadTokens: 3_000,
    cacheCreationTokens: 4_000,
    costUsd: 12.5,
    peakContextTokens: 156_800,
    compactions: 3,
    compactionTokensBefore: 180_000,
    compactionTokensAfter: 42_000,
    cacheRebuildCount: 2,
    largestCacheRebuildTokens: 90_000,
    activeTimeCliSec: 4 * 60 * 60 + 12 * 60,
    blockedOnUserMs: 38 * 60 * 1000,
    models: ["claude-fable-5"],
    pullRequests: [
      {
        number: 4218,
        url: "https://github.com/acme/widgets/pull/4218",
        title: "Link sessions to pull requests",
        repositoryHost: "github.com",
        repositoryFullName: "acme/widgets",
      },
    ],
    ...over,
  };
}

/** A session carrying one number and nothing else worth reading. */
function sessionOfTokens({
  sessionId,
  title,
  totalTokens,
  lastEventOccurredAtMs,
}: {
  sessionId: string;
  title: string;
  totalTokens: number;
  lastEventOccurredAtMs: number;
}) {
  return sessionRow({
    sessionId,
    title,
    inputTokens: totalTokens,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    lastEventOccurredAtMs,
    startedAtMs: lastEventOccurredAtMs,
  });
}

/**
 * A fresh element every call. React bails out of a re-render handed the very
 * same element object, so a shared constant would make `rerender` a no-op.
 */
const tableElement = () => <SessionsTable projectId="proj-personal" projectSlug="acme-personal" />;

/** The surface the table is mounted in, rebuilt per render. */
let host: FakeCodingAgentActivityHost;

function renderTable(query: Record<string, string> = {}) {
  host = fakeCodingAgentActivityHost({ query });
  return render(tableElement(), { wrapper: codingAgentHostWrapper(host) });
}

/** The same table mounted on a group project, which lists its member projects' sessions. */
function renderGroupTable() {
  host = fakeCodingAgentActivityHost();
  return render(<SessionsTable projectId="proj-group" projectSlug="acme-group" />, {
    wrapper: codingAgentHostWrapper(host),
  });
}

/** Every address the table wrote, in order. */
const writtenQueries = () => host.recording.queries.map((write) => write.next);

/** The session titles the table is currently drawing, top to bottom. */
const listedTitles = () =>
  Array.from(document.querySelectorAll("tbody tr")).map(
    (row) => row.querySelector("td p")?.textContent ?? "",
  );

/** The heading cell a sortable column announces its state on. */
const headingFor = (label: string) =>
  screen.getByRole("button", { name: label }).closest("th") as HTMLElement;

/** One stored turn, as the conversation lookup hands it over. */
const turn = (over: Record<string, unknown> = {}) => ({
  traceId: "trace-last",
  timestamp: LONG_AGO + 5_000,
  name: "turn",
  status: "ok",
  ...over,
});

function pinTurns(turns: unknown[]) {
  utils.traces.conversationContext.fetch.mockResolvedValue({
    conversationId: "session-1",
    total: turns.length,
    turns,
  });
}

beforeEach(() => {
  for (const key of Object.keys(queryImpls)) delete queryImpls[key];
  vi.clearAllMocks();
  pinTurns([turn({ traceId: "trace-first", timestamp: LONG_AGO }), turn()]);
  utils.codingAgents.lastTurn.fetch.mockResolvedValue(null);
});

afterEach(() => {
  cleanup();
});

describe("the personal Sessions table", () => {
  describe("given a personal workspace with coding-agent sessions", () => {
    /** @scenario "The page lists my recent sessions with their context economics" */
    /** @scenario "the application renders a coding-agent session list" */
    it("gives each session a row carrying its context, compactions, rebuilds and waiting time", () => {
      pinSessions([sessionRow()]);

      renderTable();

      expect(screen.getByText("Link sessions to pull requests")).toBeInTheDocument();
      expect(screen.getByText("acme/widgets · feat/git-context")).toBeInTheDocument();

      // Everything the session consumed across its life, over the context it
      // was carrying at its heaviest.
      expect(screen.getByText("Total 10K")).toBeInTheDocument();
      expect(screen.getByText("Peak 156.8K")).toBeInTheDocument();

      expect(screen.getByText("3 compactions")).toBeInTheDocument();
      expect(screen.getByText("2 cache rebuilds")).toBeInTheDocument();

      expect(screen.getByText("4h 12m active")).toBeInTheDocument();
      expect(screen.getByText("38m waiting")).toBeInTheDocument();

      expect(screen.getByText("$12.50")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Open pull request #4218" })).toBeInTheDocument();
    });

    /** @scenario "Active and waiting time, and compactions and cache rebuilds, share one text size" */
    it("draws active and waiting time, and compactions and rebuilds, at one text size", () => {
      pinSessions([sessionRow()]);

      renderTable();

      const fontSizeOf = (text: string) => getComputedStyle(screen.getByText(text)).fontSize;
      expect(fontSizeOf("4h 12m active")).not.toBe("");
      expect(fontSizeOf("38m waiting")).toBe(fontSizeOf("4h 12m active"));
      expect(fontSizeOf("2 cache rebuilds")).toBe(fontSizeOf("3 compactions"));
    });

    it("explains what the two context figures each count", async () => {
      pinSessions([sessionRow()]);
      const user = userEvent.setup();
      renderTable();

      await user.hover(screen.getByText("Peak 156.8K"));

      expect(
        await screen.findByText(/largest context carried into a single model call/i),
      ).toBeInTheDocument();
    });

    it("puts the tokens a compaction dropped behind the count", async () => {
      pinSessions([sessionRow()]);
      const user = userEvent.setup();
      renderTable();

      await user.hover(screen.getByText("3 compactions"));

      expect(await screen.findByText("Compacted from 180K to 42K tokens")).toBeInTheDocument();
      expect(await screen.findByText("Largest cache rebuild 90K tokens")).toBeInTheDocument();
    });

    it("reads a session that never compacted or rebuilt as having neither", () => {
      pinSessions([sessionRow({ compactions: 0, cacheRebuildCount: 0, pullRequests: [] })]);

      renderTable();

      expect(screen.queryByText(/compaction/)).not.toBeInTheDocument();
      expect(screen.queryByText(/cache rebuild/)).not.toBeInTheDocument();
    });
  });

  describe("given a personal workspace with no coding-agent sessions", () => {
    /** @scenario "A workspace with no sessions says so" */
    it("says nothing has been recorded yet and offers nothing to narrow", () => {
      pinSessions([]);

      renderTable();

      expect(screen.getByText("No sessions recorded yet")).toBeInTheDocument();
      // Nothing to search or narrow: the toolbar would be furniture over an
      // empty room.
      expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
      expect(screen.queryByRole("table")).not.toBeInTheDocument();
    });

    /** @scenario "A link to a session that is not listed says so" */
    it("still says a linked session is not listed when there are none", async () => {
      pinSessions([]);

      renderTable({ session: "ghost-session" });

      await waitFor(() =>
        expect(host.recording.infos).toContainEqual(
          expect.objectContaining({ title: "That session is not listed here" }),
        ),
      );
      expect(writtenQueries()).toEqual([{}]);
    });
  });

  describe("given a session whose agent never generated a title", () => {
    /** @scenario "A session with no title is named by its agent and the day it started" */
    it("names it by its agent and start day and still says where it ran", () => {
      pinSessions([sessionRow({ title: null })]);

      renderTable();

      expect(screen.getByText(/^Claude Code session · \w{3} \d{1,2}/)).toBeInTheDocument();
      expect(screen.getByText("acme/widgets · feat/git-context")).toBeInTheDocument();
    });
  });

  describe("given a pi session, whose spans carry no prompt and no title", () => {
    /** @scenario "A pi session falls back to its agent's name rather than to a span name" */
    it("names it by its agent, never after a span name or pi's session id", () => {
      const sessionId = "0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
      pinSessions([
        sessionRow({
          sessionId,
          title: null,
          agent: "pi",
          agentVersion: "",
          models: ["claude-opus-4-7"],
        }),
      ]);

      renderTable();

      expect(screen.getByText(/^pi session/)).toBeInTheDocument();
      expect(screen.queryByText(/pi\.harness|pi\.ai\.request/)).not.toBeInTheDocument();
      expect(screen.queryByText(sessionId)).not.toBeInTheDocument();
    });
  });

  describe("given a session whose branch has no pull request", () => {
    /** @scenario "A session with no pull request reads as none" */
    it("reads the pull request cell as absent", () => {
      pinSessions([sessionRow({ pullRequests: [] })]);

      renderTable();

      expect(screen.queryByText("#4218")).not.toBeInTheDocument();
      // Every other cell on this row has something to say, so the one
      // placeholder on screen is the pull request cell's.
      expect(screen.getAllByText("—")).toHaveLength(1);
    });
  });

  describe("given a session row that lists a pull request", () => {
    /** @scenario "A pull request number opens what the change cost, not GitHub" */
    it("opens the pull request's detail and not the session replay", async () => {
      pinSessions([sessionRow()]);
      const user = userEvent.setup();
      renderTable();

      await user.click(screen.getByText("#4218"));

      // The detail opens from the table's own query key now, rather than
      // through the application's drawer registry.
      expect(writtenQueries()).toEqual([{ pullRequest: "github.com|acme/widgets|4218" }]);
    });

    /** @scenario "Pull requests with one number in two repositories are told apart" */
    it("names each same-numbered pull request by its repository", () => {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const linked = (repositoryFullName: string) => ({
        number: 7,
        url: `https://github.com/${repositoryFullName}/pull/7`,
        title: "Same number",
        repositoryHost: "github.com",
        repositoryFullName,
      });
      pinSessions([
        sessionRow({ pullRequests: [linked("acme/widgets"), linked("alice/widgets")] }),
      ]);
      renderTable();

      expect(
        screen.getByRole("button", { name: "Open pull request acme/widgets#7" }),
      ).toHaveTextContent("acme/widgets#7");
      expect(
        screen.getByRole("button", { name: "Open pull request alice/widgets#7" }),
      ).toHaveTextContent("alice/widgets#7");
      expect(consoleError.mock.calls.flat().join(" ")).not.toMatch(/same key/);
      consoleError.mockRestore();
    });

    /** @scenario "Pull requests with one number in two repositories are told apart" */
    it("names the host when the same repository and number come from two hosts", () => {
      const linked = (repositoryHost: string) => ({
        number: 7,
        url: `https://${repositoryHost}/acme/widgets/pull/7`,
        title: "Same repository name",
        repositoryHost,
        repositoryFullName: "acme/widgets",
      });
      pinSessions([
        sessionRow({ pullRequests: [linked("github.com"), linked("github.example.com")] }),
      ]);
      renderTable();

      expect(
        screen.getByRole("button", {
          name: "Open pull request github.example.com/acme/widgets#7",
        }),
      ).toHaveTextContent("github.example.com/acme/widgets#7");
    });

    /** @scenario "A pull request from another repository opens in that repository" */
    it("opens a subagent's pull request in the repository it was opened in", async () => {
      pinSessions([
        sessionRow({
          pullRequests: [
            {
              number: 7,
              url: "https://github.com/acme/gadgets/pull/7",
              title: "Subagent work",
              repositoryHost: "github.com",
              repositoryFullName: "acme/gadgets",
            },
          ],
        }),
      ]);
      const user = userEvent.setup();
      renderTable();

      await user.click(screen.getByText("#7"));

      expect(writtenQueries()).toEqual([{ pullRequest: "github.com|acme/gadgets|7" }]);
    });

    /** @scenario "A pull request number is drawn as something to choose" */
    it("underlines the number", () => {
      pinSessions([sessionRow()]);
      renderTable();

      expect(screen.getByText("#4218")).toHaveStyle({
        textDecoration: "underline",
      });
    });
  });

  describe("given a session that drove more pull requests than the row lists", () => {
    it("links the first few and puts the rest behind a hover", async () => {
      pinSessions([
        sessionRow({
          pullRequests: [4218, 4219, 4220, 4221, 4222].map((number) => ({
            number,
            url: `https://github.com/acme/widgets/pull/${number}`,
            title: `Pull request ${number}`,
            repositoryHost: "github.com",
            repositoryFullName: "acme/widgets",
          })),
        }),
      ]);
      const user = userEvent.setup();
      renderTable();

      expect(screen.getByText("#4218")).toBeInTheDocument();
      expect(screen.getByText("#4221")).toBeInTheDocument();
      expect(screen.queryByText("#4222")).not.toBeInTheDocument();

      await user.hover(screen.getByText("+1"));
      expect(await screen.findByText("#4222 Pull request 4222")).toBeInTheDocument();
    });
  });

  describe("given a page of sessions from several repositories", () => {
    beforeEach(() => {
      pinSessions([
        sessionRow(),
        sessionRow({
          sessionId: "session-2",
          title: "Retry the ingestion queue",
          repositoryName: "gateway",
          gitBranch: "fix/queue-retry",
          gitBranches: ["chore/first-pass", "fix/queue-retry"],
          agent: "codex",
          models: ["gpt-5-mini"],
          pullRequests: [
            {
              number: 7001,
              url: "https://github.com/acme/gateway/pull/7001",
              title: "Retry the ingestion queue",
              repositoryHost: "github.com",
              repositoryFullName: "acme/gateway",
            },
          ],
        }),
      ]);
    });

    /** @scenario "The table narrows to the sessions matching a search" */
    it("keeps only the sessions matching the title, repository, branch, agent, model or pull request", async () => {
      const user = userEvent.setup();
      renderTable();

      const search = screen.getByRole("searchbox");
      const listed = () => screen.queryByText("Link sessions to pull requests");
      const other = () => screen.queryByText("Retry the ingestion queue");

      await user.type(search, "RETRY THE INGESTION");
      expect(other()).toBeInTheDocument();
      expect(listed()).not.toBeInTheDocument();

      await user.clear(search);
      await user.type(search, "acme/GATEWAY");
      expect(other()).toBeInTheDocument();
      expect(listed()).not.toBeInTheDocument();

      // A branch the session moved off is still a branch it drove, so it is
      // still a way back to the session.
      await user.clear(search);
      await user.type(search, "chore/first-pass");
      expect(other()).toBeInTheDocument();
      expect(listed()).not.toBeInTheDocument();

      await user.clear(search);
      await user.type(search, "gpt-5-mini");
      expect(other()).toBeInTheDocument();
      expect(listed()).not.toBeInTheDocument();

      await user.clear(search);
      await user.type(search, "codex");
      expect(other()).toBeInTheDocument();
      expect(listed()).not.toBeInTheDocument();

      for (const numeric of ["#4218", "4218"]) {
        await user.clear(search);
        await user.type(search, numeric);
        expect(listed()).toBeInTheDocument();
        expect(other()).not.toBeInTheDocument();
      }

      await user.clear(search);
      await user.type(search, "nothing here");
      expect(screen.getByText("No sessions match")).toBeInTheDocument();
      // The way back is where the reader left it.
      expect(screen.getByRole("searchbox")).toHaveValue("nothing here");
    });
  });

  describe("given sessions last updated at different times", () => {
    /** @scenario "A period keeps the sessions that worked inside it" */
    it("lists only the sessions last updated inside the chosen period", async () => {
      pinSessions([
        sessionRow({
          sessionId: "warm",
          title: "Worked on this morning",
          lastEventOccurredAtMs: Date.now() - 2 * 60 * 60 * 1000,
          startedAtMs: Date.now() - 3 * 60 * 60 * 1000,
        }),
        sessionRow({
          sessionId: "cold",
          title: "Untouched for a month",
          lastEventOccurredAtMs: Date.now() - 40 * DAY_MS,
          startedAtMs: Date.now() - 41 * DAY_MS,
        }),
      ]);
      const user = userEvent.setup();
      renderTable();

      // Nothing is hidden until the reader asks for a window.
      expect(screen.getByText("Untouched for a month")).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: /all time/i }));
      await user.click(await screen.findByText("Last 7 days"));

      expect(screen.getByText("Worked on this morning")).toBeInTheDocument();
      expect(screen.queryByText("Untouched for a month")).not.toBeInTheDocument();
    });
  });

  describe("given a past period and a session that worked all through it", () => {
    /** @scenario "A period keeps the sessions that worked inside it" */
    it("keeps the session still running today and drops the one that stopped before", async () => {
      pinSessions([
        sessionRow({
          sessionId: "long",
          title: "Open since last month",
          startedAtMs: Date.now() - 40 * DAY_MS,
          lastEventOccurredAtMs: Date.now() - 60 * 60 * 1000,
        }),
        sessionRow({
          sessionId: "stopped",
          title: "Stopped a month ago",
          startedAtMs: Date.now() - 31 * DAY_MS,
          lastEventOccurredAtMs: Date.now() - 30 * DAY_MS,
        }),
      ]);
      const user = userEvent.setup();
      renderTable();

      await user.click(screen.getByRole("button", { name: /all time/i }));
      fireEvent.change(await screen.findByLabelText("Start date"), {
        target: { value: localInputValue(Date.now() - 20 * DAY_MS) },
      });
      fireEvent.change(screen.getByLabelText("End date"), {
        target: { value: localInputValue(Date.now() - 10 * DAY_MS) },
      });

      expect(await screen.findByText("Open since last month")).toBeInTheDocument();
      expect(screen.queryByText("Stopped a month ago")).not.toBeInTheDocument();
    });
  });

  describe("given a sessions list refused by a rule on the conversation id", () => {
    /** @scenario "The sessions list says why it was refused" */
    it("says a rule restricts it and who to ask", () => {
      const error = { code: "trace_attribute_values_withheld", httpStatus: 403, fault: "customer" };
      queryImpls["codingAgents.sessionsList"] = () => ({
        data: undefined,
        isLoading: false,
        isError: true,
        error: { data: { error } },
      });
      renderTable();

      expect(screen.getByText(/ask a project admin for access/)).toBeInTheDocument();
    });
  });

  describe("given a period the server finds no session active in", () => {
    /** @scenario "A picked period with no sessions keeps the toolbar to change it back" */
    it("says no session matches and offers to clear the period, keeping the picker", async () => {
      queryImpls["codingAgents.sessionsList"] = (input) => ({
        data: (input as { usageWindow?: unknown }).usageWindow
          ? []
          : [
              sessionRow({
                sessionId: "cold",
                title: "Untouched for a month",
                lastEventOccurredAtMs: Date.now() - 40 * DAY_MS,
                startedAtMs: Date.now() - 41 * DAY_MS,
              }),
            ],
        isLoading: false,
        isError: false,
        isFetched: true,
      });
      const user = userEvent.setup();
      renderTable();

      await user.click(screen.getByRole("button", { name: /all time/i }));
      await user.click(await screen.findByText("Last 7 days"));

      expect(await screen.findByText("No sessions match")).toBeInTheDocument();
      expect(screen.queryByText("No sessions recorded yet")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: /last 7 days/i })).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: "Clear filters" }));

      expect(await screen.findByText("Untouched for a month")).toBeInTheDocument();
    });
  });

  describe("given a session listed with its lifetime totals", () => {
    /** @scenario "Picking a period asks for that period's totals and says so" */
    it("asks for the picked period's totals and says the Total covers that period", async () => {
      const inputs: unknown[] = [];
      queryImpls["codingAgents.sessionsList"] = (input) => {
        inputs.push(input);
        return {
          data: [
            sessionRow({
              lastEventOccurredAtMs: Date.now() - 60 * 60 * 1000,
              startedAtMs: Date.now() - 90 * DAY_MS,
            }),
          ],
          isLoading: false,
          isError: false,
          isFetched: true,
        };
      };
      const user = userEvent.setup();
      renderTable();

      expect(inputs.at(-1)).toEqual({ projectId: expect.any(String), usageWindow: undefined });

      await user.click(screen.getByRole("button", { name: /all time/i }));
      await user.click(await screen.findByText("Last 7 days"));

      const asked = inputs.at(-1) as { usageWindow?: { fromMs: number; toMs: number } };
      expect(asked.usageWindow?.toMs).toBeGreaterThan(asked.usageWindow?.fromMs ?? Infinity);
      expect(asked.usageWindow!.toMs - asked.usageWindow!.fromMs).toBeGreaterThan(6 * DAY_MS);
      expect(asked.usageWindow!.toMs - asked.usageWindow!.fromMs).toBeLessThan(8 * DAY_MS);

      await user.hover(screen.getByText("Peak 156.8K"));
      expect(
        await screen.findByText(/model calls consumed in the selected period/i),
      ).toBeInTheDocument();
    });

    /** @scenario "The previous period's totals are not shown while the picked one loads" */
    it("hides the previous totals behind a placeholder until the picked period answers", async () => {
      queryImpls["codingAgents.sessionsList"] = (input) => ({
        data: [
          sessionRow({
            title: "Open since spring",
            lastEventOccurredAtMs: Date.now() - 60 * 60 * 1000,
            startedAtMs: Date.now() - 90 * DAY_MS,
          }),
        ],
        isLoading: false,
        isError: false,
        isPlaceholderData: (input as { usageWindow?: unknown }).usageWindow !== undefined,
      });
      const user = userEvent.setup();
      renderTable();
      expect(screen.getByText("Peak 156.8K")).toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: /all time/i }));
      await user.click(await screen.findByText("Last 7 days"));

      expect(screen.getByText("Open since spring")).toBeInTheDocument();
      expect(screen.getAllByTestId("session-usage-pending")).toHaveLength(2);
      expect(screen.queryByText("Peak 156.8K")).not.toBeInTheDocument();
    });
  });

  describe("given a listed page of sessions", () => {
    beforeEach(() => {
      // The three orders are deliberately all different, so returning to the
      // default is a real return rather than the input order coming back.
      pinSessions([
        sessionOfTokens({
          sessionId: "s1",
          title: "Light session",
          totalTokens: 5_000,
          lastEventOccurredAtMs: LONG_AGO - 3_000,
        }),
        sessionOfTokens({
          sessionId: "s2",
          title: "Heavy session",
          totalTokens: 900_000,
          lastEventOccurredAtMs: LONG_AGO - 2_000,
        }),
        sessionOfTokens({
          sessionId: "s3",
          title: "Middling session",
          totalTokens: 20_000,
          lastEventOccurredAtMs: LONG_AGO - 1_000,
        }),
      ]);
    });

    /** @scenario "Every column sorts, and sorting has a way back" */
    /** @scenario "the application renders a coding-agent session list" */
    it("sorts from a heading, reverses on the second choice, and returns to the opening order on the third", async () => {
      const user = userEvent.setup();
      renderTable();

      expect(headingFor("Last update")).toHaveAttribute("aria-sort", "descending");
      expect(headingFor("Context")).toHaveAttribute("aria-sort", "none");
      const opening = listedTitles();
      expect(opening).toEqual(["Middling session", "Heavy session", "Light session"]);

      await user.click(screen.getByRole("button", { name: "Context" }));
      expect(headingFor("Context")).toHaveAttribute("aria-sort", "descending");
      expect(headingFor("Last update")).toHaveAttribute("aria-sort", "none");
      expect(listedTitles()).toEqual(["Heavy session", "Middling session", "Light session"]);

      await user.click(screen.getByRole("button", { name: "Context" }));
      expect(headingFor("Context")).toHaveAttribute("aria-sort", "ascending");
      expect(listedTitles()).toEqual(["Light session", "Middling session", "Heavy session"]);

      await user.click(screen.getByRole("button", { name: "Context" }));
      expect(headingFor("Context")).toHaveAttribute("aria-sort", "none");
      expect(headingFor("Last update")).toHaveAttribute("aria-sort", "descending");
      expect(listedTitles()).toEqual(opening);
    });
  });

  describe("given more sessions than one page shows", () => {
    /** @scenario "The table pages through more sessions than fit at once" */
    it("lists the following sessions when the page is changed", async () => {
      pinSessions(
        Array.from({ length: 12 }, (_, index) =>
          sessionOfTokens({
            sessionId: `session-${index}`,
            title: `Session ${index}`,
            totalTokens: 1_000,
            lastEventOccurredAtMs: LONG_AGO - index * 1_000,
          }),
        ),
      );
      const user = userEvent.setup();
      renderTable();

      fireEvent.change(screen.getByTestId("pagination-page-size"), {
        target: { value: "10" },
      });
      expect(screen.getByText("Session 0")).toBeInTheDocument();
      expect(screen.queryByText("Session 11")).not.toBeInTheDocument();

      await user.click(screen.getByRole("button", { name: /next/i }));

      expect(screen.getByText("Session 11")).toBeInTheDocument();
      expect(screen.queryByText("Session 0")).not.toBeInTheDocument();
    });
  });

  describe("given a listed session", () => {
    beforeEach(() => {
      pinSessions([sessionRow()]);
    });

    /** @scenario "Choosing a session opens its terminal replay" */
    it("opens the session's last turn in the terminal view, over the table", async () => {
      const user = userEvent.setup();
      renderTable();

      await user.click(screen.getByText("Link sessions to pull requests"));

      // The drawer is somebody else's component and it opens from the address,
      // so what this table owes is the address.
      await waitFor(() =>
        expect(writtenQueries()).toEqual([
          {
            "drawer.open": "traceV2Details",
            "drawer.traceId": "trace-last",
            "drawer.t": String(LONG_AGO + 5_000),
            "drawer.mode": "terminal",
            "drawer.projectId": "proj-personal",
          },
        ]),
      );
      expect(utils.traces.conversationContext.fetch).toHaveBeenCalledWith({
        projectId: "proj-personal",
        conversationId: "session-1",
      });
      // The replay opens where the reader already is; nothing navigates.
      expect(host.recording.navigations).toEqual([]);
    });

    it("marks the row as busy while the session's turns are being looked up", async () => {
      let resolveTurns: (value: unknown) => void = () => undefined;
      utils.traces.conversationContext.fetch.mockReturnValue(
        new Promise((resolve) => {
          resolveTurns = resolve;
        }),
      );
      const user = userEvent.setup();
      renderTable();

      await user.click(screen.getByText("Link sessions to pull requests"));
      expect(document.querySelector("tbody tr")).toHaveAttribute("aria-busy", "true");

      resolveTurns({ conversationId: "session-1", total: 1, turns: [turn()] });
      await waitFor(() =>
        expect(document.querySelector("tbody tr")).toHaveAttribute("aria-busy", "false"),
      );
    });

    it("pays for the lookup on hover so the click opens straight away", async () => {
      const user = userEvent.setup();
      renderTable();

      await user.hover(screen.getByText("Link sessions to pull requests"));

      expect(utils.codingAgents.lastTurn.prefetch).toHaveBeenCalledWith({
        projectId: "proj-personal",
        sessionId: "session-1",
      });
    });

    it("says so plainly when the session stored no turns to replay", async () => {
      pinTurns([]);
      const user = userEvent.setup();
      renderTable();

      await user.click(screen.getByText("Link sessions to pull requests"));

      await waitFor(() =>
        expect(host.recording.infos).toContainEqual(
          expect.objectContaining({
            title: "No stored traces for this session yet",
          }),
        ),
      );
      expect(writtenQueries()).toEqual([]);
    });

    /** @scenario "A session whose traces are filed under its launcher's thread still replays" */
    it("opens the session's own latest trace when its conversation is named by a launcher", async () => {
      pinTurns([]);
      utils.codingAgents.lastTurn.fetch.mockResolvedValue({
        traceId: "trace-mapped",
        occurredAtMs: LONG_AGO + 9_000,
      });
      const user = userEvent.setup();
      renderTable();

      await user.click(screen.getByText("Link sessions to pull requests"));

      await waitFor(() =>
        expect(writtenQueries()).toEqual([
          {
            "drawer.open": "traceV2Details",
            "drawer.traceId": "trace-mapped",
            "drawer.t": String(LONG_AGO + 9_000),
            "drawer.mode": "terminal",
            "drawer.projectId": "proj-personal",
          },
        ]),
      );
      expect(utils.codingAgents.lastTurn.fetch).toHaveBeenCalledWith({
        projectId: "proj-personal",
        sessionId: "session-1",
      });
      expect(host.recording.infos).toEqual([]);
    });

    /** @scenario "The replay opens on the session's newest stored turn, not the first page of its history" */
    it("opens the session's newest stored trace over the last turn of the first conversation page", async () => {
      utils.codingAgents.lastTurn.fetch.mockResolvedValue({
        traceId: "trace-newest",
        occurredAtMs: LONG_AGO + 90_000,
      });
      const user = userEvent.setup();
      renderTable();

      await user.click(screen.getByText("Link sessions to pull requests"));

      await waitFor(() =>
        expect(writtenQueries()).toEqual([
          {
            "drawer.open": "traceV2Details",
            "drawer.traceId": "trace-newest",
            "drawer.t": String(LONG_AGO + 90_000),
            "drawer.mode": "terminal",
            "drawer.projectId": "proj-personal",
          },
        ]),
      );
      expect(utils.traces.conversationContext.fetch).not.toHaveBeenCalled();
    });

    /** @scenario "A session link opens that session's terminal replay" */
    it("opens the linked session's replay and drops the link, keeping Langy's question", async () => {
      renderTable({ session: "session-1", langy: "open", langyPrompt: "Why so many tokens?" });

      await waitFor(() =>
        expect(writtenQueries()).toEqual([
          {
            langy: "open",
            langyPrompt: "Why so many tokens?",
            "drawer.open": "traceV2Details",
            "drawer.traceId": "trace-last",
            "drawer.t": String(LONG_AGO + 5_000),
            "drawer.mode": "terminal",
            "drawer.projectId": "proj-personal",
          },
        ]),
      );
    });

    /** @scenario "A session name link opens the newest session with that name" */
    it("opens the newest session with the linked name", async () => {
      pinSessions([
        sessionRow({ sessionId: "older", title: "Scout", lastEventOccurredAtMs: LONG_AGO }),
        sessionRow({
          sessionId: "newer",
          title: "Scout",
          lastEventOccurredAtMs: LONG_AGO + DAY_MS,
        }),
      ]);
      renderTable({ sessionName: "Scout" });

      await waitFor(() => expect(writtenQueries()).toHaveLength(1));
      expect(utils.traces.conversationContext.fetch).toHaveBeenCalledWith({
        projectId: "proj-personal",
        conversationId: "newer",
      });
    });

    /** @scenario "A link to a session that is not listed says so" */
    it("says so when the linked session is not listed, and opens nothing", async () => {
      renderTable({ sessionName: "Ghost" });

      await waitFor(() =>
        expect(host.recording.infos).toContainEqual(
          expect.objectContaining({ title: "That session is not listed here" }),
        ),
      );
      expect(writtenQueries()).toEqual([{}]);
    });

    /** @scenario "A session link opens that session's terminal replay" */
    it("drops a lookup the project moved on from while the new list loads", async () => {
      let failFirst: (error: Error) => void = () => {};
      utils.traces.conversationContext.fetch
        .mockReturnValueOnce(
          new Promise((_, reject) => {
            failFirst = reject;
          }),
        )
        .mockReturnValue(new Promise(() => {}));
      const { rerender } = renderTable({ session: "session-1" });
      await waitFor(() => expect(utils.traces.conversationContext.fetch).toHaveBeenCalled());

      queryImpls["codingAgents.sessionsList"] = () => ({
        data: undefined,
        isLoading: true,
        isError: false,
        isFetched: false,
      });
      rerender(<SessionsTable projectId="proj-other" projectSlug="acme-other" />);
      failFirst(new Error("clickhouse is down"));

      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(host.recording.failures).toEqual([]);
    });

    it("reports a failed lookup rather than opening an empty replay", async () => {
      utils.traces.conversationContext.fetch.mockRejectedValue(new Error("clickhouse is down"));
      const user = userEvent.setup();
      renderTable();

      await user.click(screen.getByText("Link sessions to pull requests"));

      await waitFor(() => expect(host.recording.failures.length).toBe(1));
      expect(writtenQueries()).toEqual([]);
    });

    it("does not open the replay when the row's actions menu is used", async () => {
      const user = userEvent.setup();
      renderTable();

      await user.click(
        screen.getByRole("button", {
          name: "Actions for Link sessions to pull requests",
        }),
      );

      expect(writtenQueries()).toEqual([]);
    });

    it("sends the reader to the trace explorer from the row's actions menu", async () => {
      const user = userEvent.setup();
      renderTable();

      await user.click(
        screen.getByRole("button", {
          name: "Actions for Link sessions to pull requests",
        }),
      );
      await user.click(await screen.findByText("View on Trace Explorer"));

      await waitFor(() =>
        expect(host.recording.navigations).toEqual([
          `/acme-personal/traces?drawer.open=traceV2Details&drawer.traceId=trace-last&drawer.t=${LONG_AGO + 5_000}&drawer.mode=terminal`,
        ]),
      );
    });

    /** @scenario "A pull request number opens what the change cost, not GitHub" */
    it("leaves a pull request number to its own detail rather than to the replay", async () => {
      const user = userEvent.setup();
      renderTable();

      await user.click(screen.getByText("#4218"));

      expect(writtenQueries()).toEqual([{ pullRequest: "github.com|acme/widgets|4218" }]);
    });
  });

  describe("given an open terminal replay reached from the table", () => {
    /** @scenario "Leaving the replay returns to the table as it was" */
    it("leaves the table sorted, narrowed and paged exactly as it was", async () => {
      pinSessions([
        sessionOfTokens({
          sessionId: "s1",
          title: "Queue light session",
          totalTokens: 5_000,
          lastEventOccurredAtMs: LONG_AGO - 3_000,
        }),
        sessionOfTokens({
          sessionId: "s2",
          title: "Queue heavy session",
          totalTokens: 900_000,
          lastEventOccurredAtMs: LONG_AGO - 2_000,
        }),
        sessionOfTokens({
          sessionId: "s3",
          title: "Elsewhere entirely",
          totalTokens: 20_000,
          lastEventOccurredAtMs: LONG_AGO - 1_000,
        }),
      ]);
      const user = userEvent.setup();
      renderTable();

      await user.type(screen.getByRole("searchbox"), "Queue");
      await user.click(screen.getByRole("button", { name: "Context" }));
      const narrowed = listedTitles();
      expect(narrowed).toEqual(["Queue heavy session", "Queue light session"]);

      await user.click(screen.getByText("Queue heavy session"));
      await waitFor(() => expect(writtenQueries().length).toBeGreaterThan(0));

      // Closing is the drawer's own doing, and it is what makes the table
      // visible again rather than what rebuilds it. What has to hold is that
      // opening the replay left this table standing: still narrowed, still
      // sorted, still on its page, and never navigated away from. A table the
      // reader was sent away from would have nothing to come back to.
      expect(listedTitles()).toEqual(narrowed);
      expect(screen.getByRole("searchbox")).toHaveValue("Queue");
      expect(headingFor("Context")).toHaveAttribute("aria-sort", "descending");
      expect(host.recording.navigations).toEqual([]);
    });
  });
});

describe("the group project's Sessions table", () => {
  describe("given two member projects that recorded the same session id", () => {
    beforeEach(() => {
      pinSessions([
        sessionRow({
          tenantId: "member-a",
          projectName: "Alice's workspace",
          sessionId: "shared",
          title: "Session from member A",
          lastEventOccurredAtMs: LONG_AGO + DAY_MS,
        }),
        sessionRow({
          tenantId: "member-b",
          projectName: "Bob's workspace",
          sessionId: "shared",
          title: "Session from member B",
        }),
      ]);
    });

    const rowTitled = (title: string): HTMLTableRowElement => {
      const row = screen.getByText(title).closest("tr");
      if (row === null) throw new Error(`no row is titled ${title}`);
      return row;
    };

    /**
     * @see specs/governance/aggregate-project.feature
     * @scenario "The group project's Sessions page names the member project on each row"
     */
    it("draws both sessions as their own rows, each naming its member project", () => {
      renderGroupTable();

      expect(listedTitles()).toEqual(["Session from member A", "Session from member B"]);
      expect(
        screen.getAllByTestId("coding-agent-session-project").map((cell) => cell.textContent),
      ).toEqual(["Alice's workspace", "Bob's workspace"]);
    });

    /**
     * @see specs/governance/aggregate-project.feature
     * @scenario "Opening a member project's session replays that member's conversation"
     */
    it("reads member B's conversation for member B's row and leaves member A's row idle", async () => {
      let resolveTurns: (value: unknown) => void = () => undefined;
      utils.traces.conversationContext.fetch.mockReturnValue(
        new Promise((resolve) => {
          resolveTurns = resolve;
        }),
      );
      const user = userEvent.setup();
      renderGroupTable();

      await user.click(screen.getByText("Session from member B"));

      expect(utils.traces.conversationContext.fetch).toHaveBeenCalledWith({
        projectId: "proj-group",
        conversationId: "shared",
        tenantId: "member-b",
      });
      expect(rowTitled("Session from member B")).toHaveAttribute("aria-busy", "true");
      expect(rowTitled("Session from member A")).toHaveAttribute("aria-busy", "false");

      resolveTurns({ conversationId: "shared", total: 1, turns: [turn()] });
      await waitFor(() =>
        expect(writtenQueries()).toEqual([
          {
            "drawer.open": "traceV2Details",
            "drawer.traceId": "trace-last",
            "drawer.t": String(LONG_AGO + 5_000),
            "drawer.mode": "terminal",
            "drawer.projectId": "proj-group",
            "drawer.tenantId": "member-b",
          },
        ]),
      );
    });

    it("pays for member B's lookup on hover under member B", async () => {
      const user = userEvent.setup();
      renderGroupTable();

      await user.hover(screen.getByText("Session from member B"));

      expect(utils.codingAgents.lastTurn.prefetch).toHaveBeenCalledWith({
        projectId: "member-b",
        sessionId: "shared",
      });
    });
  });

  /**
   * @see specs/governance/aggregate-project.feature
   * @scenario "The group project's Sessions page names the member project on each row"
   */
  it("names no project when every row came from one", () => {
    pinSessions([sessionRow(), sessionRow({ sessionId: "session-2", title: "Second session" })]);

    renderTable();

    expect(screen.queryAllByTestId("coding-agent-session-project")).toEqual([]);
  });
});

/** A moment as the `yyyy-MM-ddTHH:mm` text a datetime-local input holds. */
function localInputValue(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
