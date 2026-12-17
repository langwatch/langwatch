import { createUiQueryClient } from "@langwatch/browser/query-client";
import {
  answeringUiTransport,
  UiProcedureRefusal,
  type UiProcedureCall,
} from "@langwatch/browser/testing-transport";
/**
 * @vitest-environment jsdom
 * The code access card's request lifecycle: renewing on screen, getting a new command, and the
 * terminal's answer. The card's tRPC hooks run unmocked over the real transport; the test answers
 * `langy.*` on the wire like the server.
 * @see specs/langy/langy-code-access.feature
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { featureFlagClient } from "@langwatch/feature-flag-client";
import type { LangyControlRequestState } from "@langwatch/langy-contract";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../../../../../behavior/langy-api.ts";
import { useLangyLocalControlStore } from "../../../../../behavior/langy-local-control.store.ts";
import {
  LangyHostApi,
  LangyHostProvider,
  type LangyRouteReading,
} from "../../../../../model/langy-host.ts";
import { writeLocalFolderPick } from "../../../../tools/model/langy-code-access-pick.ts";
import { LangyCodeAccessCard } from "../../../../tools/ui/sections/langy-code-access-card.tsx";

class FakeLangyHost extends LangyHostApi {
  project() {
    return { id: "p_1", slug: "acme", name: "acme" };
  }
  organization() {
    return { id: "org_1" };
  }
  team() {
    return { id: "team_1" };
  }
  organizationRole() {
    return "MEMBER";
  }
  currentUser() {
    return undefined;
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

const START = 1_000_000;
const RENEWED_TTL_MS = 30 * 60_000;
const NOT_FOUND = new UiProcedureRefusal("langy_conversation_not_found", 404);

/** What the server holds and how it answers, changed by the test between calls. */
type Server = {
  state: LangyControlRequestState;
  expiresAt: number;
  renewals: unknown[];
  workspaceReads: number;
  refuseRenewal: boolean;
  refuseReadAfterRenewal: boolean;
  /** Every read from now on is refused. */
  refuseReads: boolean;
  /** The renewed request has already run out by the time the card reads it back. */
  renewalLapsesBeforeRead: boolean;
  /** The terminal approved; the folder has not attached yet, so no request is open. */
  approvedAttaching: boolean;
  /** How far the server's clock is behind the card's; negative when it is ahead. */
  lagMs: number;
};

let clock = START;
let server: Server;

function pendingRequest(expiresAt: number) {
  return {
    id: `req_${expiresAt}`,
    conversationId: "c_1",
    conversationTitle: "Fix the checkout agent",
    conversationUrl: "/acme/langy/c_1",
    projectId: "p_1",
    projectName: "acme",
    createdAt: new Date(START).toISOString(),
    expiresAt: new Date(expiresAt).toISOString(),
  };
}

/** The folder state the way the platform reads it: an open request past its time is expired. */
function folderState() {
  const pastDue = server.state === "open" && server.expiresAt <= clock - server.lagMs;
  const state = pastDue && !server.approvedAttaching ? "expired" : server.state;
  const holdsRequest = state === "open" && !server.approvedAttaching;
  return {
    connected: false,
    workspace: null,
    skipAllowed: false,
    skipPermissions: false,
    pendingRequest: holdsRequest ? pendingRequest(server.expiresAt) : null,
    requestState: state,
    codeAccessPreference: null,
  };
}

async function answer({ path, input }: UiProcedureCall): Promise<unknown> {
  switch (path) {
    case "langy.getLocalWorkspace":
      server.workspaceReads += 1;
      if (server.refuseReads) throw NOT_FOUND;
      if (server.refuseReadAfterRenewal && server.renewals.length > 0) throw NOT_FOUND;
      return folderState();
    case "langy.renewLocalControlRequest":
      server.renewals.push(input);
      if (server.refuseRenewal) throw new UiProcedureRefusal("internal_error", 500);
      server.state = "open";
      server.expiresAt = server.renewalLapsesBeforeRead ? clock - 1 : clock + RENEWED_TTL_MS;
      return { expiresAt: new Date(server.expiresAt).toISOString() };
    case "featureFlag.isEnabled":
      return { enabled: false };
    case "github.getConnectionStatus":
      return { configured: true, installations: [{ installationId: "i1", accountLogin: "acme" }] };
    default:
      throw new Error(`unexpected call: ${path}`);
  }
}

function renderCard(over: Partial<Parameters<typeof LangyCodeAccessCard>[0]> = {}) {
  const client = answeringUiTransport(answer);
  const queryClient = createUiQueryClient({ onMutationError: () => undefined });
  return render(
    <featureFlagClient.Provider client={client} queryClient={queryClient}>
      <api.Provider client={client} queryClient={queryClient}>
        <DesignSystemProvider forcedTheme="light">
          <LangyHostProvider value={new FakeLangyHost()}>
            <LangyCodeAccessCard
              projectId="p_1"
              conversationId="c_1"
              callId="call-1"
              organizationId="org_1"
              now={() => clock}
              onChoiceSelect={() => undefined}
              onAskAgain={() => undefined}
              {...over}
            />
          </LangyHostProvider>
        </DesignSystemProvider>
      </api.Provider>
    </featureFlagClient.Provider>,
  );
}

/** Moves the clock past the request's end and lets the countdown tick once. */
function runOut() {
  clock = server.expiresAt + 1_000;
  act(() => {
    vi.advanceTimersByTime(1_000);
  });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

beforeEach(() => {
  // Only the countdown's interval is faked; the wire and the query client keep real time.
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  localStorage.clear();
  clock = START;
  server = {
    state: "open",
    expiresAt: START + 60_000,
    renewals: [],
    workspaceReads: 0,
    refuseRenewal: false,
    refuseReadAfterRenewal: false,
    refuseReads: false,
    renewalLapsesBeforeRead: false,
    approvedAttaching: false,
    lagMs: 0,
  };
  useLangyLocalControlStore.getState().reset("c_1");
});

const SAME_CONVERSATION = { projectId: "p_1", conversationId: "c_1" };

describe("given a waiting card left on screen", () => {
  beforeEach(() => {
    writeLocalFolderPick({ conversationId: "c_1", callId: "call-1" });
  });

  /** @scenario "A waiting card renews its request when its time runs out" */
  it("records a fresh request when the countdown runs out and keeps the command on screen", async () => {
    renderCard();
    await screen.findByText(/Expires in 1 minute/);

    runOut();

    expect(await screen.findByText(/Renewing the request/)).toBeDefined();
    expect(screen.getByText("npx langwatch@latest langy --share-control")).toBeDefined();
    expect(screen.queryByText("This request expired.")).toBeNull();
    expect(await screen.findByText(/Expires in 30 minutes/)).toBeDefined();
    expect(server.renewals).toEqual([SAME_CONVERSATION]);
  });

  /** @scenario "A card left on screen stops renewing after eight renewals" */
  it("stops renewing after eight renewals and offers a new command", async () => {
    renderCard();
    await screen.findByText(/Expires in 1 minute/);

    for (let round = 1; round <= 8; round++) {
      runOut();
      await vi.waitFor(() => expect(server.renewals).toHaveLength(round));
      await screen.findByText(/Expires in 30 minutes/);
    }
    runOut();

    expect(await screen.findByText("This request expired.")).toBeDefined();
    expect(screen.getByRole("button", { name: "Get a new command" })).toBeDefined();
    expect(server.renewals).toHaveLength(8);
  });

  /** @scenario "A renewal that fails says so and offers a new command" */
  it("says the request expired and why the renewal failed, with a new command offered", async () => {
    server.refuseRenewal = true;
    renderCard();
    await screen.findByText(/Expires in 1 minute/);

    runOut();

    expect(await screen.findByRole("alert")).toBeDefined();
    expect(screen.getByText("This request expired.")).toBeDefined();
    expect(screen.getByRole("button", { name: "Get a new command" })).toBeDefined();
    expect(screen.queryByText(/Renewing the request/)).toBeNull();
    expect(server.renewals).toHaveLength(1);
  });

  it("stops saying it renews when the new request cannot be read back", async () => {
    server.refuseReadAfterRenewal = true;
    renderCard();
    await screen.findByText(/Expires in 1 minute/);

    runOut();

    expect(await screen.findByText("Could not read the new request. Try again.")).toBeDefined();
    expect(screen.queryByText(/Renewing the request/)).toBeNull();
    expect(screen.getByRole("button", { name: "Get a new command" })).toBeDefined();
    expect(server.renewals).toHaveLength(1);
  });

  /** @scenario "A renewed request that already ran out before the card read it offers a new command" */
  it("stops saying it renews when the new request ran out before it was read", async () => {
    server.renewalLapsesBeforeRead = true;
    renderCard();
    await screen.findByText(/Expires in 1 minute/);

    runOut();

    expect(
      await screen.findByText("The new request ran out before I could read it. Try again."),
    ).toBeDefined();
    expect(screen.getByText("This request expired.")).toBeDefined();
    expect(screen.queryByText(/Renewing the request/)).toBeNull();
    expect(screen.getByRole("button", { name: "Get a new command" })).toBeDefined();
    expect(server.renewals).toHaveLength(1);
  });

  /** @scenario "A card on screen does not renew a request the terminal already answered" */
  it("reads again and records nothing when the terminal declined since the last read", async () => {
    renderCard();
    await screen.findByText(/Expires in 1 minute/);
    server.state = "declined";

    runOut();

    expect(await screen.findByText("This request was declined in the terminal.")).toBeDefined();
    expect(server.renewals).toEqual([]);
  });

  it("reads again and records nothing when the terminal approved since the last read", async () => {
    renderCard();
    await screen.findByText(/Expires in 1 minute/);
    server.approvedAttaching = true;

    runOut();

    expect(await screen.findByText(/Waiting for you to approve in the terminal/)).toBeDefined();
    await vi.waitFor(() => expect(server.workspaceReads).toBeGreaterThan(1));
    expect(screen.queryByText(/Renewing the request/)).toBeNull();
    expect(screen.queryByText(/Expires in/)).toBeNull();
    expect(server.renewals).toEqual([]);
  });

  /** @scenario "A card that cannot read the request before renewing says so" */
  it("says so and records nothing when the read before renewing fails", async () => {
    renderCard();
    await screen.findByText(/Expires in 1 minute/);
    server.refuseReads = true;

    runOut();

    expect(await screen.findByText("Could not check the request. Try again.")).toBeDefined();
    expect(screen.getByRole("button", { name: "Get a new command" })).toBeDefined();
    expect(server.renewals).toEqual([]);
  });

  it("renews when the card's clock runs ahead of the server's", async () => {
    server.lagMs = 5_000;
    renderCard();
    await screen.findByText(/Expires in 1 minute/);

    runOut();

    expect(await screen.findByText(/Expires in 30 minutes/)).toBeDefined();
    expect(server.renewals).toEqual([SAME_CONVERSATION]);
  });

  it("renews when the platform reads the request as expired before the card's countdown ends", async () => {
    renderCard();
    await screen.findByText(/Expires in 1 minute/);
    server.lagMs = -120_000;

    act(() => {
      useLangyLocalControlStore.getState().recordWorkspace({
        conversationId: "c_1",
        // Any live folder event makes the card read the platform again.
        workspace: { state: "disconnected", name: "acme-app", root: "/acme-app", hostname: "mbp" },
      });
    });

    expect(await screen.findByText(/Expires in 30 minutes/)).toBeDefined();
    expect(server.renewals).toEqual([SAME_CONVERSATION]);
  });

  it("never renews a card read from a past conversation", async () => {
    renderCard({ onChoiceSelect: undefined, onAskAgain: undefined });
    await screen.findByText(/Expires in 1 minute/);

    runOut();

    expect(await screen.findByText("This request expired.")).toBeDefined();
    expect(server.renewals).toEqual([]);
  });
});

describe("given a picked card whose request is over", () => {
  beforeEach(() => {
    writeLocalFolderPick({ conversationId: "c_1", callId: "call-1" });
  });

  /** @scenario "A card reopened after its request expired says so" */
  it("says the request expired, how long one lasts, and offers a new command", async () => {
    server.state = "expired";
    renderCard();

    expect(await screen.findByText("This request expired.")).toBeDefined();
    expect(screen.getByText(/A request lasts 30 minutes/)).toBeDefined();
    expect(screen.queryByText(/Waiting for you to approve/)).toBeNull();
    expect(screen.queryByText("npx langwatch@latest langy --share-control")).toBeNull();
    expect(screen.getByRole("button", { name: "Get a new command" })).toBeDefined();
    expect(server.renewals).toEqual([]);
  });

  it("opens expired, without renewing, when the countdown already ran out before it mounted", async () => {
    server.lagMs = 5_000;
    clock = server.expiresAt + 1_000;
    renderCard();

    expect(await screen.findByText("This request expired.")).toBeDefined();
    expect(screen.getByText("Get a new command")).toBeDefined();
    await vi.waitFor(() => expect(server.workspaceReads).toBeGreaterThan(1));
    expect(server.renewals).toEqual([]);
  });

  /** @scenario "Trying again opens a fresh request on the same card" */
  it("records a fresh request for the same conversation and shows its countdown", async () => {
    server.state = "expired";
    let chose = false;
    renderCard({ onChoiceSelect: () => (chose = true) });

    fireEvent.click(await screen.findByText("Get a new command"));

    expect(await screen.findByText(/Expires in 30 minutes/)).toBeDefined();
    expect(server.renewals).toEqual([SAME_CONVERSATION]);
    expect(chose).toBe(false);
  });
});

describe("given a fresh card whose request already expired", () => {
  /** @scenario "Choosing the local folder after the request expired opens a fresh one" */
  it("opens a fresh request for the same conversation when the folder is chosen", async () => {
    server.state = "expired";
    renderCard();

    fireEvent.click(await screen.findByText("Share local folder"));

    expect(await screen.findByText(/Expires in 30 minutes/)).toBeDefined();
    expect(server.renewals).toEqual([SAME_CONVERSATION]);
  });
});
