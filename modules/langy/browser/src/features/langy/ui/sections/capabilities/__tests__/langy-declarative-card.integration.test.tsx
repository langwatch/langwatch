/**
 * The declarative card renders every catalog-described result from its body widget — rows, facts,
 * stats, diff, text — plus the honest failure state: unreadable output renders as "couldn't read
 * this result", never as a confident wrong empty state.
 * @vitest-environment jsdom
 * @see specs/langy/langy-capability-cards.feature
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import type { CapabilityBodyWidget, CliResultDigest } from "@langwatch/langy-contract";
import { fireEvent, render, screen } from "@testing-library/react";
import { cloneElement, type ReactElement } from "react";
import type * as rechartsModule from "recharts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolveCapability } from "../../../../../../model/langy-capability-registry.ts";
import {
  LangyHostApi,
  LangyHostProvider,
  type LangyHostOrganization,
  type LangyHostProject,
  type LangyHostTeam,
  type LangyRouteReading,
} from "../../../../../../model/langy-host.ts";
import type { CapabilityData } from "../../../../behavior/use-capability-data.ts";
import { type LangySend, LangySendProvider } from "../../langy-send-context.tsx";
import { LangyDeclarativeCard } from "../langy-declarative-card.tsx";

/**
 * A minimal host: the deep-link chip and the row links both resolve through
 * `useRouter`, which throws outside a `LangyHostProvider` — the component
 * moved from reading Next's router directly to reading it off the host.
 */
vi.mock("@langwatch/feature-flag-client", () => ({
  useFeatureFlag: () => ({ enabled: true, isLoading: false }),
}));

class FakeLangyHost extends LangyHostApi {
  project(): LangyHostProject | undefined {
    return { id: "project-acme", slug: "acme", name: "acme" };
  }
  organization(): LangyHostOrganization | undefined {
    return { id: "org-1" };
  }
  team(): LangyHostTeam | undefined {
    return { id: "team-1" };
  }
  organizationRole() {
    return "MEMBER";
  }
  currentUser() {
    return { id: "user-1", email: "staff@langwatch.ai" };
  }
  hasOrganizationPermission() {
    return false;
  }
  hasPermission() {
    return true;
  }
  isLoading() {
    return false;
  }
  isDemoProject() {
    return false;
  }
  route(): LangyRouteReading {
    return { params: {}, query: {}, pathname: "/" };
  }
  setQuery() {}
  navigate() {}
  planManagementUrl() {
    return undefined;
  }
  succeeded() {}
  failed() {}
}
const host = new FakeLangyHost();

// The hydration seam is mocked: these tests pin RENDERING per hydration state;
// the hook's own resolution rules live in useCapabilityData.unit.test.tsx.
const idleData: CapabilityData = {
  status: "idle",
  rows: [],
  loadedCount: 0,
  totalCount: null,
  isHydrating: false,
};
const useCapabilityDataMock = vi.fn((): CapabilityData => idleData);
vi.mock("../../../../behavior/use-capability-data.ts", () => ({
  useCapabilityData: () => useCapabilityDataMock(),
}));

// jsdom measures every element as 0x0, at which recharts' ResponsiveContainer
// draws nothing at all — so the chart body would be invisible to the test for
// a reason that has nothing to do with the card.
vi.mock("recharts", async (importOriginal) => {
  const actual = await importOriginal<typeof rechartsModule>();
  return {
    ...actual,
    // Typed with the props being injected: a bare `ReactElement` has unknown
    // props, so `cloneElement` has no overload that accepts these.
    ResponsiveContainer: ({
      children,
    }: {
      children: ReactElement<{ width?: number; height?: number }>;
    }) => cloneElement(children, { width: 640, height: 200 }),
  };
});

beforeEach(() => {
  useCapabilityDataMock.mockReturnValue(idleData);
});

function renderCard({
  name,
  input = {},
  output,
  send = null,
}: {
  name: string;
  input?: unknown;
  output: unknown;
  /** The panel's send; null renders the card the way a replayed turn does. */
  send?: LangySend | null;
}) {
  const descriptor = resolveCapability(name);
  if (!descriptor) throw new Error(`no descriptor for ${name}`);
  return render(
    <DesignSystemProvider forcedTheme="light">
      <LangyHostProvider value={host}>
        <LangySendProvider value={send}>
          <LangyDeclarativeCard
            descriptor={descriptor}
            input={input}
            output={output}
            projectSlug="acme"
          />
        </LangySendProvider>
      </LangyHostProvider>
    </DesignSystemProvider>,
  );
}

// The global test-setup defines a non-configurable window.matchMedia stub, so
// this assigns over it (it is writable) and restores the original after each
// test rather than using vi.stubGlobal (which redefines and throws).
const originalMatchMedia = window.matchMedia;

/** Point `prefers-reduced-motion` at a fixed answer for one test. */
function mockReducedMotion(matches: boolean) {
  window.matchMedia = (query: string): MediaQueryList => ({
    matches: query.includes("prefers-reduced-motion") ? matches : false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  });
}

afterEach(() => {
  window.matchMedia = originalMatchMedia;
});

describe("LangyDeclarativeCard", () => {
  describe("given a collection read (rows widget)", () => {
    const output = JSON.stringify({
      data: [
        { id: "eval_1", name: "Faithfulness", status: "enabled" },
        { id: "eval_2", name: "Toxicity" },
        { id: "eval_3", name: "PII leak" },
        { id: "eval_4", name: "Latency budget" },
        { id: "eval_5", name: "Answer relevancy" },
        { id: "eval_6", name: "Conciseness" },
      ],
      pagination: { total: 9 },
    });

    describe("when the card renders", () => {
      it("titles the card with the honest total and lists the rows", () => {
        renderCard({ name: "langwatch.evaluator.list", output });

        expect(screen.getByText("9 evaluators")).toBeTruthy();
        expect(screen.getByText("Faithfulness")).toBeTruthy();
      });

      it("caps the list and says how many more there are", () => {
        renderCard({ name: "langwatch.evaluator.list", output });

        expect(screen.queryByText("Conciseness")).toBeNull();
        expect(screen.getByText("+4 more")).toBeTruthy();
      });

      it("links each row to its resource when the surface has one", () => {
        renderCard({ name: "langwatch.evaluator.list", output });

        const row = screen.getByText("Faithfulness").closest("a");
        expect(row?.getAttribute("href")).toBe(
          "/acme/evaluators?drawer.open=evaluatorEditor&drawer.evaluatorId=eval_1",
        );
      });
    });
  });

  describe("given a collection whose rows are named by kind", () => {
    // The UI actions a page accepts are keyed by kind and carry no name, so
    // every row fell back to the numbered noun: "UI action 1", "UI action 2".
    // The list said how many there were and nothing about any of them.
    const output = JSON.stringify({
      actions: [
        { kind: "workbench.getState", permission: "experiments:view" },
        { kind: "workbench.duplicateTarget", permission: "experiments:update" },
      ],
    });

    describe("when the card renders", () => {
      /** @scenario The listed actions read as what they do */
      it("names each row by its kind", () => {
        renderCard({ name: "langwatch.ui.actions", output });

        expect(screen.getByText("workbench.getState")).toBeTruthy();
        expect(screen.getByText("workbench.duplicateTarget")).toBeTruthy();
        expect(screen.queryByText("UI action 1")).toBeNull();
      });

      /** @scenario A listed action with a display name keeps it */
      it("still prefers a real name when the row has one", () => {
        renderCard({
          name: "langwatch.ui.actions",
          output: JSON.stringify({
            actions: [{ kind: "workbench.getState", name: "Read the workbench" }],
          }),
        });

        expect(screen.getByText("Read the workbench")).toBeTruthy();
        expect(screen.queryByText("workbench.getState")).toBeNull();
      });
    });
  });

  describe("given a collection read that matched nothing", () => {
    describe("when the card renders", () => {
      /** @scenario "A genuinely empty read still earns its card" */
      it("says there are none — a real answer, not a failure", () => {
        renderCard({
          name: "langwatch.evaluator.list",
          output: JSON.stringify({ data: [] }),
        });

        expect(screen.getByText("No evaluators yet.")).toBeTruthy();
        expect(screen.queryByText(/Couldn.t read/)).toBeNull();
      });
    });
  });

  describe("given a single-resource read (facts widget)", () => {
    describe("when the card renders", () => {
      it("shows the resource's fields as a label-value grid", () => {
        renderCard({
          name: "langwatch.evaluator.get",
          output: JSON.stringify({
            id: "eval_1",
            name: "Faithfulness",
            status: "enabled",
            updatedAt: "2026-07-01",
          }),
        });

        expect(screen.getByText("Faithfulness")).toBeTruthy();
        expect(screen.getByText("status")).toBeTruthy();
        expect(screen.getByText("enabled")).toBeTruthy();
        expect(screen.getByText("updated at")).toBeTruthy();
      });
    });
  });

  describe("given a result with figures (stats widget)", () => {
    const output = JSON.stringify({ last24h: 128, last7d: 900 });

    describe("when the reader prefers reduced motion", () => {
      it("shows the final figures with no animation", () => {
        mockReducedMotion(true);
        renderCard({ name: "langwatch.ingest.health", output });

        expect(screen.getByText("128")).toBeTruthy();
        expect(screen.getByText("900")).toBeTruthy();
      });
    });

    describe("when the card renders", () => {
      it("labels each figure from the result's own fields", () => {
        mockReducedMotion(true);
        renderCard({ name: "langwatch.ingest.health", output });

        expect(screen.getByText("last24h")).toBeTruthy();
        expect(screen.getByText("last7d")).toBeTruthy();
      });
    });
  });

  describe("given a prompt push (diff widget)", () => {
    describe("when the result names what changed", () => {
      /** @scenario "A prompt push renders what changed" */
      it("shows the prompt, its new version, and the changed fields", () => {
        renderCard({
          name: "langwatch.prompt.push",
          output: JSON.stringify({
            name: "support-agent",
            version: 4,
            changes: { temperature: { from: 0.2, to: 0.7 }, messages: {} },
          }),
        });

        expect(screen.getByText("support-agent")).toBeTruthy();
        expect(screen.getByText("Version 4")).toBeTruthy();
        expect(screen.getByText("temperature")).toBeTruthy();
        expect(screen.getByText("messages")).toBeTruthy();
      });
    });
  });

  describe("given a settled write", () => {
    describe("when a resource was created", () => {
      it("renders the created card with the saved name", () => {
        renderCard({
          name: "langwatch.trigger.create",
          input: { name: "Alert on errors" },
          output: "Created trigger Alert on errors",
        });

        expect(screen.getByText("New automation")).toBeTruthy();
        expect(screen.getByText("Alert on errors")).toBeTruthy();
        expect(screen.getByText("Created and ready to use.")).toBeTruthy();
      });
    });

    // A create that never happened returns nothing at all. Whether such a call
    // reaches a card at all is `hasCapabilityCard`'s decision, and the answer is
    // no — see capabilityCardSelection.unit.test.ts.

    describe("when a create returned the resource it created", () => {
      it("renders the created card", () => {
        renderCard({
          name: "langwatch.scenario.create",
          input: { name: "Customer support agent" },
          output: { id: "scenario_1", name: "Customer support agent" },
        });

        expect(screen.getByText("Created and ready to use.")).toBeTruthy();
      });
    });

    describe("when a scenario was created in a live conversation", () => {
      const createdScenario = {
        name: "langwatch.scenario.create",
        input: { name: "Customer support agent" },
        output: { id: "scenario_1", name: "Customer support agent" },
      };

      /** @scenario "A created scenario offers to run against the connected agent" */
      it("offers to run it against the agent, and waits while Langy answers", () => {
        const { unmount } = renderCard({
          ...createdScenario,
          send: { send: vi.fn(), isTurnInFlight: false },
        });
        const offer = screen.getByTestId("langy-card-run-scenario");
        expect(offer).toHaveTextContent("Run against my agent");
        expect(offer).not.toBeDisabled();
        unmount();

        renderCard({
          ...createdScenario,
          send: { send: vi.fn(), isTurnInFlight: true },
        });
        expect(screen.getByTestId("langy-card-run-scenario")).toBeDisabled();
      });

      /** @scenario "Choosing the run offer asks Langy in words, through the composer" */
      it("sends the run as a message when the offer is chosen", () => {
        const send = vi.fn();
        renderCard({
          ...createdScenario,
          send: { send, isTurnInFlight: false },
        });

        fireEvent.click(screen.getByTestId("langy-card-run-scenario"));

        expect(send).toHaveBeenCalledWith(
          'Run scenario "Customer support agent" against my connected agent',
        );
      });

      /** @scenario "A created scenario in a replayed conversation offers no run" */
      it("offers no run when the card can route no request", () => {
        renderCard({ ...createdScenario, send: null });

        expect(screen.getByText("Created and ready to use.")).toBeTruthy();
        expect(screen.queryByTestId("langy-card-run-scenario")).toBeNull();
      });

      it("offers no run on another created resource", () => {
        renderCard({
          name: "langwatch.trigger.create",
          input: { name: "Alert on errors" },
          output: "Created trigger Alert on errors",
          send: { send: vi.fn(), isTurnInFlight: false },
        });

        expect(screen.queryByTestId("langy-card-run-scenario")).toBeNull();
      });
    });

    describe("when a resource was removed", () => {
      it("renders the removed card", () => {
        renderCard({
          name: "langwatch.trigger.delete",
          input: { id: "trigger_1" },
          output: "Deleted",
        });

        expect(screen.getByText("Delete automation")).toBeTruthy();
        expect(screen.getByText("Removed.")).toBeTruthy();
      });
    });
  });

  describe("given the onboarding commands Langy runs at the end of a guided path", () => {
    describe("when the complete-path card renders", () => {
      /** @scenario "The done marker is one line" */
      it("draws the one line the result carries, and no label and value rows", () => {
        renderCard({
          name: "langwatch.onboarding.complete-path",
          input: { command: "langwatch onboarding complete-path coding --format json" },
          output: { text: "Coding Agent Tracking set up" },
        });

        expect(screen.getByText("Coding Agent Tracking set up")).toBeTruthy();
        expect(screen.queryByText("text")).toBeNull();
        expect(screen.queryByText(/Couldn.t read this result/)).toBeNull();
      });
    });

    describe("when the state card renders", () => {
      /** @scenario "The onboarding state card reads in customer copy" */
      it("draws the picks, the provider and the tour as label and value rows", () => {
        renderCard({
          name: "langwatch.onboarding.state",
          input: { command: "langwatch onboarding state --format json" },
          output: {
            paths: "Evals & LLM Ops, Gateway",
            currentPath: "Evals & LLM Ops",
            provider: "OpenAI · gpt-5.2",
            tour: "Completed",
          },
        });

        expect(screen.getByText("current path")).toBeTruthy();
        expect(screen.getByText("Evals & LLM Ops, Gateway")).toBeTruthy();
        expect(screen.getByText("OpenAI · gpt-5.2")).toBeTruthy();
        expect(screen.getByText("Completed")).toBeTruthy();
      });
    });
  });

  describe("given a resource the catalog has never heard of", () => {
    describe("when the card renders", () => {
      /** @scenario "A LangWatch action the panel does not recognise yet still reads cleanly" */
      it("still shows a readable card worded from the command", () => {
        renderCard({
          name: "langwatch.flux-capacitor.list",
          output: JSON.stringify({
            data: [{ id: "fc_1", name: "Prototype" }],
          }),
        });

        expect(screen.getByText("Flux capacitors")).toBeTruthy();
        expect(screen.getByText("Prototype")).toBeTruthy();
      });

      /** @scenario "A LangWatch action the panel does not recognise yet still reads cleanly" */
      it("offers no link rather than a broken one", () => {
        renderCard({
          name: "langwatch.flux-capacitor.list",
          output: JSON.stringify({ data: [] }),
        });

        expect(screen.queryByText(/Open in/)).toBeNull();
      });
    });
  });

  describe("given output the card cannot read", () => {
    // Truncated JSON: looks like a document, parses as nothing.
    const truncated = '{"data":[{"id":"eval_1","name":"Fai';

    describe("when the card renders", () => {
      it("owns the failure instead of inventing an empty result", () => {
        renderCard({ name: "langwatch.evaluator.list", output: truncated });

        expect(screen.getByText(/Couldn.t read this result/)).toBeTruthy();
        expect(screen.queryByText("No evaluators yet.")).toBeNull();
      });

      /** @scenario "Any card that cannot read its result says so" */
      it("says it could not read the result, invents no rows and keeps the way into the surface", () => {
        renderCard({ name: "langwatch.evaluator.list", output: truncated });

        expect(screen.getByText(/Couldn.t read this result/)).toBeTruthy();
        expect(screen.queryByText("No evaluators yet.")).toBeNull();
        expect(screen.getByText(/Open in Evaluators/)).toBeTruthy();
      });

      it("still offers the way into the surface", () => {
        renderCard({ name: "langwatch.evaluator.list", output: truncated });

        expect(screen.getByText(/Open in Evaluators/)).toBeTruthy();
      });
    });
  });

  describe("given plain console output that is not a document", () => {
    describe("when the card renders", () => {
      it("shows the output's own lines (text fallback)", () => {
        renderCard({
          name: "langwatch.governance.status",
          output: "Governance is set up\nAll ingestion sources healthy",
        });

        expect(screen.getByText("Governance is set up")).toBeTruthy();
        expect(screen.getByText("All ingestion sources healthy")).toBeTruthy();
      });
    });
  });

  describe("given a collection read whose references hydrate fresh data", () => {
    const digest: CliResultDigest = {
      resource: "prompt",
      verb: "list",
      strategy: "id-ref",
      ids: ["prompt_1", "prompt_2"],
      counts: { returned: 2, total: 7 },
    };

    const renderHydrated = () => {
      const descriptor = resolveCapability("langwatch.prompt.list")!;
      return render(
        <DesignSystemProvider forcedTheme="light">
          <LangyHostProvider value={host}>
            <LangyDeclarativeCard
              descriptor={descriptor}
              input={{}}
              output=""
              digest={digest}
              projectSlug="acme"
            />
          </LangyHostProvider>
        </DesignSystemProvider>,
      );
    };

    describe("when the hydrated rows arrive", () => {
      it("renders the current names with the digest's honest counts", () => {
        useCapabilityDataMock.mockReturnValue({
          status: "hydrated",
          rows: [
            { id: "prompt_1", primary: "support/greeting" },
            { id: "prompt_2", primary: "support/refund" },
          ],
          loadedCount: 2,
          totalCount: 7,
          isHydrating: false,
        });
        renderHydrated();

        expect(screen.getByText("7 prompts")).toBeTruthy();
        expect(screen.getByText("support/greeting")).toBeTruthy();
        expect(screen.getByText("+5 more")).toBeTruthy();
      });
    });

    describe("when the hydration reports no total of its own", () => {
      /** @scenario A list too large for the chat counts the rows the reduction removed */
      it("titles the card with the digest total, not the rows it sampled", () => {
        useCapabilityDataMock.mockReturnValue({
          status: "hydrated",
          rows: [
            { id: "prompt_1", primary: "support/greeting" },
            { id: "prompt_2", primary: "support/refund" },
          ],
          loadedCount: 2,
          totalCount: null,
          isHydrating: false,
        });
        renderHydrated();

        expect(screen.getByText("7 prompts")).toBeTruthy();
        expect(screen.getByText("+5 more")).toBeTruthy();
      });
    });

    describe("when none of the referenced prompts exist any more", () => {
      /** @scenario "A deleted entity renders honestly" */
      it("says so honestly instead of inventing an empty list", () => {
        useCapabilityDataMock.mockReturnValue({
          status: "hydrated",
          rows: [],
          loadedCount: 0,
          totalCount: 7,
          isHydrating: false,
        });
        renderHydrated();

        expect(screen.getByText("These prompts are no longer available.")).toBeTruthy();
        expect(screen.getByText("7 prompts")).toBeTruthy();
        expect(screen.getByText(/Open in Prompts/)).toBeTruthy();
        expect(screen.queryByText("No prompts yet.")).toBeNull();
      });
    });
  });

  describe("given a page action Langy carried out on the open page", () => {
    /** @scenario "Every LangWatch action Langy takes shows a result card" */
    it("titles the card with the action, and spends no row on the correlation id", () => {
      renderCard({
        name: "langwatch.ui.call",
        output: JSON.stringify({
          kind: "workbench.duplicateTarget",
          status: "done",
          executedVia: "browser",
          actionId: "i5KRzS-5c2UVUD99UzyWw",
          result: { targetId: "target-cW6HpQ0S" },
        }),
      });

      // "UI action" stays as the overline: it names the family. The title is
      // the one line that has to say what happened.
      expect(screen.getByText("Duplicate target")).toBeTruthy();
      expect(screen.queryByText("action id")).toBeNull();
      expect(screen.queryByText("i5KRzS-5c2UVUD99UzyWw")).toBeNull();
    });

    /** @scenario "The card for an action on the open page links nowhere else" */
    it("offers no link away from the page it changed", () => {
      renderCard({
        name: "langwatch.ui.call",
        output: JSON.stringify({
          kind: "monitor.update",
          status: "done",
          executedVia: "browser",
          actionId: "action-1",
          result: { revision: "2" },
        }),
      });

      expect(screen.getByText("Update")).toBeTruthy();
      expect(screen.queryByText(/Open in/)).toBeNull();
    });
  });
});

/**
 * The body widget the catalog names, when that widget is not one this card had a branch
 * for.
 */
describe("given a body widget the catalog names", () => {
  /** The same descriptor the call resolves to, re-seated on one widget. */
  function renderWithBody({ body, output }: { body: CapabilityBodyWidget; output: unknown }) {
    const descriptor = resolveCapability("langwatch.analytics.query");
    if (!descriptor) throw new Error("no descriptor for analytics query");
    return render(
      <DesignSystemProvider forcedTheme="light">
        <LangyHostProvider value={host}>
          <LangyDeclarativeCard
            descriptor={{ ...descriptor, body }}
            input={{}}
            output={output}
            projectSlug="acme"
          />
        </LangyHostProvider>
      </DesignSystemProvider>,
    );
  }

  const trend = {
    series: [
      {
        name: "Total cost",
        points: [
          { t: "2026-07-13", v: 0.11 },
          { t: "2026-07-14", v: 0.28 },
        ],
      },
    ],
    title: "Total cost",
    unit: "usd",
    currentPeriod: [],
  };

  describe("when the widget is a chart and the result is plottable", () => {
    it("draws the plot", () => {
      renderWithBody({ body: "chart", output: trend });

      expect(document.querySelector(".recharts-surface")).not.toBeNull();
    });
  });

  describe("when the widget is a chart and the result has nothing to plot", () => {
    it("reads the figures instead of drawing an empty axis", () => {
      renderWithBody({
        body: "chart",
        output: { currentPeriod: [], total: 4, failures: 1 },
      });

      expect(document.querySelector(".recharts-surface")).toBeNull();
      expect(screen.getByText("total")).toBeTruthy();
    });
  });

  describe("given a page action that answered a link because no page was open", () => {
    const outcome = (result: Record<string, unknown>) =>
      JSON.stringify({
        kind: "explorer.setFilter",
        status: "done",
        executedVia: "backend",
        actionId: "action-1",
        result,
      });

    /** @scenario "The card for an answered link opens the Trace Explorer" */
    it("links to the answered page under the answered label", () => {
      renderCard({
        name: "langwatch.ui.call",
        output: outcome({
          query: "status:error",
          href: "/acme/traces#all-traces?q=status%3Aerror",
          label: "View in Trace Explorer",
        }),
      });

      const link = screen.getByText("View in Trace Explorer").closest("a");
      expect(link?.getAttribute("href")).toBe("/acme/traces#all-traces?q=status%3Aerror");
    });

    describe("when the answered link leaves the app", () => {
      it("keeps the card's own link and copy", () => {
        renderCard({
          name: "langwatch.ui.call",
          output: outcome({
            href: "//elsewhere.example/acme/traces",
            label: "View in Trace Explorer",
          }),
        });

        expect(screen.queryByText("View in Trace Explorer")).toBeNull();
      });
    });
  });
});
