/**
 * @vitest-environment jsdom
 *
 * The permission card (ADR-129, specs/langy/langy-local-permissions.feature): proves the answer
 * reaches the right mutation and a settled card never re-offers the buttons.
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const answerPermission = vi.fn();
const setLocalPolicy = vi.fn();
/** What the answer mutation does, so one test can make the server refuse it. */
const answerOutcome: { refusal: unknown } = { refusal: null };
/** What the policy mutation does: a refusal, or a reply held until the test lets it go. */
const policyOutcome: { refusal: unknown; held: Promise<void> | null } = {
  refusal: null,
  held: null,
};

type WorkspaceRead = { skipPermissions: boolean };
/** The cached `getLocalWorkspace` read, the one source the panel feeds the switch from. */
const workspaceCache = {
  value: undefined as WorkspaceRead | undefined,
  listeners: new Set<() => void>(),
  write(next: WorkspaceRead | undefined) {
    workspaceCache.value = next;
    for (const listener of workspaceCache.listeners) listener();
  },
};
const workspaceInvalidate = vi.fn();

type PolicyHooks = {
  onMutate?: (input: { skipPermissions: boolean }) => unknown;
  onSuccess?: (data: unknown, input: unknown, context: unknown) => void;
  onError?: (error: unknown, input: unknown, context: unknown) => void;
  onSettled?: () => void;
};

vi.mock("../../../../../behavior/langy-api.ts", () => ({
  api: {
    langy: {
      answerLocalPermission: {
        useMutation: (hooks?: { onError?: (error: unknown) => void }) => ({
          mutate: (input: unknown, options?: { onSuccess?: () => void }) => {
            answerPermission(input);
            if (answerOutcome.refusal) {
              hooks?.onError?.(answerOutcome.refusal);
              return;
            }
            options?.onSuccess?.();
          },
          isPending: false,
        }),
      },
      setLocalPolicy: {
        useMutation: (hooks: PolicyHooks = {}) => ({
          mutate: async (input: { skipPermissions: boolean }) => {
            setLocalPolicy(input);
            const context = await hooks.onMutate?.(input);
            await policyOutcome.held;
            if (policyOutcome.refusal) hooks.onError?.(policyOutcome.refusal, input, context);
            else hooks.onSuccess?.(input, input, context);
            hooks.onSettled?.();
          },
          isPending: false,
        }),
      },
    },
    useUtils: () => ({
      langy: {
        getLocalWorkspace: {
          cancel: async () => undefined,
          getData: () => workspaceCache.value,
          setData: (
            _input: unknown,
            next: WorkspaceRead | ((old: WorkspaceRead | undefined) => WorkspaceRead | undefined),
          ) => workspaceCache.write(typeof next === "function" ? next(workspaceCache.value) : next),
          invalidate: workspaceInvalidate,
        },
      },
    }),
  },
}));

import { useLangyLocalControlStore } from "../../../../../behavior/langy-local-control.store.ts";
import type { LangyPermissionCardData } from "../../../../../model/langy-local-waits.ts";
import {
  LangyLocalPermissionCard,
  SKIP_NOT_ALLOWED_HINT,
} from "../langy-local-permission-card.tsx";

afterEach(cleanup);
beforeEach(() => {
  answerPermission.mockClear();
  setLocalPolicy.mockClear();
  answerOutcome.refusal = null;
  policyOutcome.refusal = null;
  policyOutcome.held = null;
  workspaceCache.write({ skipPermissions: false });
  workspaceInvalidate.mockClear();
  useLangyLocalControlStore.setState({ waits: {} });
});

const PENDING: LangyPermissionCardData = {
  waitId: "wait-1",
  status: "pending",
  decision: null,
  source: null,
  command: "pnpm typecheck",
  pattern: "pnpm *",
  patterns: ["pnpm *"],
  reason: "Runs the project's own type check before I commit",
  timeoutSeconds: null,
  skipOffered: true,
  workspaceName: "acme-app",
  hostname: "rogerio-mbp",
  toolCallId: null,
};

function renderCard(over: Partial<Parameters<typeof LangyLocalPermissionCard>[0]> = {}) {
  return render(
    <DesignSystemProvider forcedTheme="light">
      <LangyLocalPermissionCard
        projectId="p_1"
        conversationId="c_1"
        card={PENDING}
        skipAllowed
        skipPermissions={false}
        {...over}
      />
    </DesignSystemProvider>,
  );
}

describe("given a command the command line will not run on its own", () => {
  /** @scenario "A command outside the read-only set renders a permission card" */
  it("names the machine, the folder and the exact command, with the three answers", () => {
    renderCard();

    expect(screen.getByText("Langy wants to run on rogerio-mbp in acme-app")).toBeDefined();
    expect(screen.getByText("pnpm typecheck")).toBeDefined();
    expect(screen.getByText("Runs the project's own type check before I commit")).toBeDefined();
    expect(screen.getByText("Allow once")).toBeDefined();
    expect(screen.getByText('Allow "pnpm *" this session')).toBeDefined();
    expect(screen.getByText("Deny")).toBeDefined();
  });

  /** @scenario "Allowing once runs the command and returns its output" */
  it("sends the answer back to the wait the tool is holding", () => {
    renderCard();
    fireEvent.click(screen.getByText("Allow once"));

    expect(answerPermission).toHaveBeenCalledWith({
      projectId: "p_1",
      conversationId: "c_1",
      waitId: "wait-1",
      decision: "allow_once",
    });
  });

  it("sends the pattern grant and the denial the same way", () => {
    renderCard();
    fireEvent.click(screen.getByText('Allow "pnpm *" this session'));
    expect(answerPermission.mock.calls[0]?.[0]).toMatchObject({
      decision: "allow_pattern",
    });

    fireEvent.click(screen.getByText("Deny"));
    expect(answerPermission.mock.calls[1]?.[0]).toMatchObject({
      decision: "deny",
    });
  });
});

describe("given the conversation runs on a model allowed to skip", () => {
  /** @scenario "The skip choice is offered on the permission card" */
  it("offers to skip the checks, and says the risk is accepted", () => {
    renderCard();
    const skip = screen.getByTestId("langy-skip-permissions");
    expect(skip.getAttribute("aria-label")).toBe(
      "Skip all permission checks this session (I accept the risk)",
    );
    expect((skip as HTMLInputElement).disabled).toBe(false);
  });

  /** @scenario "Skipping records my consent and stops the cards" */
  it("records the choice for this conversation", async () => {
    renderCard();
    await userEvent.click(screen.getByTestId("langy-skip-permissions-switch"));

    expect(setLocalPolicy).toHaveBeenCalledWith({
      projectId: "p_1",
      conversationId: "c_1",
      skipPermissions: true,
    });
  });
});

/** The card fed from the cached workspace read, as the panel's waiting cards feed it. */
function CardOnCachedWorkspace() {
  const workspace = useSyncExternalStore(
    (listener) => {
      workspaceCache.listeners.add(listener);
      return () => workspaceCache.listeners.delete(listener);
    },
    () => workspaceCache.value,
  );
  return (
    <DesignSystemProvider forcedTheme="light">
      <LangyLocalPermissionCard
        projectId="p_1"
        conversationId="c_1"
        card={PENDING}
        skipAllowed
        skipPermissions={workspace?.skipPermissions ?? false}
      />
    </DesignSystemProvider>
  );
}

describe("when I turn the skip switch on while a command waits", () => {
  const switchState = () =>
    screen.getByTestId("langy-skip-permissions-switch").getAttribute("data-state");

  /** @scenario "Skipping records my consent and stops the cards" */
  it("shows on from the one click, and stays on once the choice is recorded", async () => {
    let release = () => {};
    policyOutcome.held = new Promise<void>((resolve) => {
      release = resolve;
    });
    render(<CardOnCachedWorkspace />);
    expect(switchState()).toBe("unchecked");

    await userEvent.click(screen.getByTestId("langy-skip-permissions-switch"));
    await waitFor(() => expect(switchState()).toBe("checked"));

    release();
    await waitFor(() => expect(workspaceInvalidate).toHaveBeenCalled());
    expect(switchState()).toBe("checked");
    expect(setLocalPolicy).toHaveBeenCalledTimes(1);
  });

  /** @scenario "Skipping records my consent and stops the cards" */
  it("puts the switch back and says why when the platform refuses the choice", async () => {
    policyOutcome.refusal = new Error("the provider no longer allows this model");
    render(<CardOnCachedWorkspace />);

    await userEvent.click(screen.getByTestId("langy-skip-permissions-switch"));

    await waitFor(() => expect(screen.getByRole("alert")).toBeDefined());
    expect(switchState()).toBe("unchecked");
    expect(workspaceCache.value?.skipPermissions).toBe(false);
  });
});

describe("given a model that is not allowed to skip", () => {
  /** @scenario "A model outside the allowed list cannot skip" */
  it("disables the choice and says where the allowed list lives", () => {
    renderCard({ skipAllowed: false });

    const skip = screen.getByTestId("langy-skip-permissions");
    expect((skip as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByTitle(SKIP_NOT_ALLOWED_HINT)).toBeDefined();
    expect(SKIP_NOT_ALLOWED_HINT).toContain("provider settings");
  });
});

describe("given a card that already settled", () => {
  /** @scenario "The answered card is recorded, so a reload shows the same outcome" */
  it("marks the answer and takes the buttons away", () => {
    renderCard({
      card: { ...PENDING, status: "answered", decision: "allow_once" },
    });

    expect(screen.getByText("You allowed this command once")).toBeDefined();
    expect(screen.queryByText("Allow once")).toBeNull();
    expect(screen.queryByText("Deny")).toBeNull();
  });

  /** @scenario "A pattern grant names the pattern it covers on the settled card" */
  it("names the pattern a session grant covered", () => {
    renderCard({
      card: { ...PENDING, status: "answered", decision: "allow_pattern" },
    });

    expect(screen.getByText('You allowed "pnpm *" for the session')).toBeDefined();
  });

  /** @scenario "A card left unanswered expires and Langy ends its turn in words" */
  it("says nobody answered in time", () => {
    renderCard({ card: { ...PENDING, status: "expired" } });
    expect(screen.getByText("No answer in time, Langy continued without it")).toBeDefined();
    expect(screen.queryByText("Allow once")).toBeNull();
  });

  /** @scenario "Stopping the turn closes the open question" */
  it("says a stopped turn took the card with it", () => {
    renderCard({ card: { ...PENDING, status: "cancelled" } });
    expect(screen.getByText("Cancelled with the turn")).toBeDefined();
  });

  /** @scenario "The settled card says the answer came from the terminal" */
  it("names the terminal, and the pattern the grant there covers", () => {
    renderCard({
      card: {
        ...PENDING,
        status: "answered",
        decision: "allow_pattern",
        source: "terminal",
        pattern: "uv",
        patterns: ["uv"],
      },
    });

    expect(
      screen.getByText('Answered in the terminal: allowed "uv" for this session'),
    ).toBeDefined();
    expect(screen.queryByText("Allow once")).toBeNull();
  });

  it("names the terminal for an allow once and for a denial too", () => {
    renderCard({
      card: {
        ...PENDING,
        status: "answered",
        decision: "allow_once",
        source: "terminal",
      },
    });
    expect(screen.getByText("Answered in the terminal: allowed this command once")).toBeDefined();

    cleanup();
    renderCard({
      card: {
        ...PENDING,
        status: "answered",
        decision: "deny",
        source: "terminal",
      },
    });
    expect(screen.getByText("Answered in the terminal: denied this command")).toBeDefined();
  });

  it("keeps the developer's own voice for an answer given on the card", () => {
    renderCard({
      card: {
        ...PENDING,
        status: "answered",
        decision: "allow_pattern",
        source: "panel",
      },
    });

    expect(screen.getByText('You allowed "pnpm *" for the session')).toBeDefined();
  });
});

describe("given a machine name longer than the card is wide", () => {
  const HOST = "build-runner-eu-west-1a-0042.internal.example.com";

  /** @scenario "A long machine name in the permission card wraps inside the card" */
  it("wraps the heading instead of cutting it off", () => {
    renderCard({ card: { ...PENDING, hostname: HOST, workspaceName: "support-agent" } });

    const heading = screen.getByText(/Langy wants to run on/);
    expect(heading.textContent).toBe(`Langy wants to run on ${HOST} in support-agent`);
    const style = getComputedStyle(heading);
    expect(style.whiteSpace).toBe("normal");
    expect(style.minWidth).toBe("0px");
    expect(style.overflow).not.toBe("hidden");
  });
});

describe("given a long command chain", () => {
  const CHAIN =
    'git add app/agent.py README.md && git commit -m "feat: add tracing" && git push -u origin HEAD && gh pr create --base main --title "Add tracing"';

  /** @scenario "The card shows the whole command, wrapped" */
  it("shows every character of it, wrapped rather than clipped", () => {
    renderCard({ card: { ...PENDING, command: CHAIN } });

    const command = screen.getByText(CHAIN);
    expect(command.textContent).toBe(CHAIN);
    const block = command.closest("pre");
    expect(block).not.toBeNull();
    expect(getComputedStyle(block as Element).whiteSpace).toBe("pre-wrap");
    expect(getComputedStyle(block as Element).overflowX).not.toBe("auto");
  });

  /** @scenario "The session grant button names every pattern the click covers" */
  it("names every pattern the one session grant covers", () => {
    renderCard({
      card: {
        ...PENDING,
        command: "git fetch origin && git checkout -b langy/tracing origin/main",
        pattern: "git fetch",
        patterns: ["git fetch", "git checkout"],
      },
    });

    expect(screen.getByText('Allow "git fetch" and "git checkout" this session')).toBeDefined();
    expect(screen.queryByText('Allow "git fetch" this session')).toBeNull();
  });

  /** @scenario "A pattern grant names the pattern it covers on the settled card" */
  it("says what the session grant covered once the card settles", () => {
    renderCard({
      card: {
        ...PENDING,
        status: "answered",
        decision: "allow_pattern",
        patterns: ["git fetch", "git checkout", "git push"],
      },
    });

    expect(
      screen.getByText('You allowed "git fetch", "git checkout" and "git push" for the session'),
    ).toBeDefined();
    expect(screen.queryByText("You answered this card")).toBeNull();
  });
});

describe("given a command that runs under a time limit", () => {
  /** @scenario "The card names the time limit the command runs under" */
  it("says after how long the command is stopped", () => {
    renderCard({ card: { ...PENDING, timeoutSeconds: 300 } });

    expect(screen.getByText("Stops after 5 minutes if it has not finished.")).toBeDefined();
  });

  it("says nothing about a limit when the command runs under none", () => {
    renderCard();
    expect(screen.queryByText(/Stops after/)).toBeNull();
  });
});

describe("when the answer is sent", () => {
  /** @scenario "A pattern grant names the pattern it covers on the settled card" */
  it("settles the card with the decision, before the record carries it back", () => {
    renderCard();
    fireEvent.click(screen.getByText('Allow "pnpm *" this session'));

    expect(useLangyLocalControlStore.getState().waits["wait-1"]).toMatchObject({
      status: "answered",
      decision: "allow_pattern",
    });
  });
});

describe("given the command line offered no session grant", () => {
  it("offers only the single answer and the denial", () => {
    renderCard({ card: { ...PENDING, pattern: null, patterns: [] } });

    expect(screen.getByText("Allow once")).toBeDefined();
    expect(screen.queryByText(/this session$/)).toBeNull();
  });
});

describe("given a card the terminal answered while it was still on screen", () => {
  /** @scenario "A click on a card the terminal already answered answers nothing" */
  it("settles on the terminal's answer instead of showing a failure", async () => {
    answerOutcome.refusal = {
      data: {
        error: {
          code: "langy_wait_expired",
          httpStatus: 410,
          meta: {
            waitId: "wait-1",
            outcome: "answered",
            decision: "allow_pattern",
            source: "terminal",
          },
        },
      },
    };
    renderCard();

    await userEvent.click(screen.getByRole("button", { name: "Allow once" }));

    expect(useLangyLocalControlStore.getState().waits["wait-1"]).toMatchObject({
      status: "answered",
      decision: "allow_pattern",
      source: "terminal",
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
