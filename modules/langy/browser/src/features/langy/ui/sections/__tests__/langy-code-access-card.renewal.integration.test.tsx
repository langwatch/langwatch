import { createUiQueryClient } from "@langwatch/browser/query-client";
import {
  answeringUiTransport,
  UiProcedureRefusal,
  type UiProcedureCall,
} from "@langwatch/browser/testing-transport";
/**
 * @vitest-environment jsdom
 * A waiting code access card left on screen renews its own request. The card's tRPC hooks run
 * unmocked over the real transport; the test answers `langy.*` on the wire like the server.
 * @see specs/langy/langy-code-access.feature
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "../../../../../behavior/langy-api.ts";
import {
  LangyHostApi,
  LangyHostProvider,
  type LangyRouteReading,
} from "../../../../../model/langy-host.ts";
import { writeLocalFolderPick } from "../../../../tools/model/langy-code-access-pick.ts";
import { LangyCodeAccessCard } from "../../../../tools/ui/sections/langy-code-access-card.tsx";

vi.mock("@langwatch/feature-flag-client", () => ({
  useFeatureFlag: () => ({ enabled: false, isLoading: false }),
}));

vi.mock("@langwatch/browser-host/use-router", () => ({
  useRouter: () => ({ push: () => undefined }),
}));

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
  expiresAt: number;
  renewals: unknown[];
  workspaceReads: number;
  refuseRenewal: boolean;
  refuseReadAfterRenewal: boolean;
};

let clock = START;
let server: Server;

function openRequest(expiresAt: number) {
  return {
    connected: false,
    workspace: null,
    skipAllowed: false,
    skipPermissions: false,
    pendingRequest: {
      id: `req_${expiresAt}`,
      conversationId: "c_1",
      conversationTitle: "Fix the checkout agent",
      conversationUrl: "/acme/langy/c_1",
      projectId: "p_1",
      projectName: "acme",
      createdAt: new Date(START).toISOString(),
      expiresAt: new Date(expiresAt).toISOString(),
    },
    requestState: "open",
    codeAccessPreference: null,
  };
}

async function answer({ path, input }: UiProcedureCall): Promise<unknown> {
  switch (path) {
    case "langy.getLocalWorkspace":
      server.workspaceReads += 1;
      if (server.refuseReadAfterRenewal && server.renewals.length > 0) throw NOT_FOUND;
      return openRequest(server.expiresAt);
    case "langy.renewLocalControlRequest":
      server.renewals.push(input);
      if (server.refuseRenewal) throw new UiProcedureRefusal("internal_error", 500);
      server.expiresAt = clock + RENEWED_TTL_MS;
      return { expiresAt: new Date(server.expiresAt).toISOString() };
    case "github.getConnectionStatus":
      return { configured: true, installations: [] };
    default:
      throw new Error(`unexpected call: ${path}`);
  }
}

function renderCard(over: Partial<Parameters<typeof LangyCodeAccessCard>[0]> = {}) {
  return render(
    <api.Provider
      client={answeringUiTransport(answer)}
      queryClient={createUiQueryClient({ onMutationError: () => undefined })}
    >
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
    </api.Provider>,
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
    expiresAt: START + 60_000,
    renewals: [],
    workspaceReads: 0,
    refuseRenewal: false,
    refuseReadAfterRenewal: false,
  };
  writeLocalFolderPick({ conversationId: "c_1", callId: "call-1" });
});

describe("given a waiting card left on screen", () => {
  /** @scenario "A waiting card renews its request when its time runs out" */
  it("records a fresh request when the countdown runs out and keeps the command on screen", async () => {
    renderCard();
    await screen.findByText(/Expires in 1 minute/);

    runOut();

    expect(await screen.findByText(/Renewing the request/)).toBeDefined();
    expect(screen.getByText("npx langwatch@latest langy --share-control")).toBeDefined();
    expect(screen.queryByText("This request expired.")).toBeNull();
    expect(await screen.findByText(/Expires in 30 minutes/)).toBeDefined();
    expect(server.renewals).toEqual([{ projectId: "p_1", conversationId: "c_1" }]);
    expect(server.workspaceReads).toBe(2);
  });

  /** @scenario "A card left on screen stops renewing after eight renewals" */
  it("stops renewing after eight renewals and offers a new command", async () => {
    renderCard();
    await screen.findByText(/Expires in 1 minute/);

    for (let round = 1; round <= 8; round++) {
      runOut();
      await vi.waitFor(() => expect(server.workspaceReads).toBe(round + 1));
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

  it("never renews a card read from a past conversation", async () => {
    renderCard({ onChoiceSelect: undefined, onAskAgain: undefined });
    await screen.findByText(/Expires in 1 minute/);

    runOut();

    expect(await screen.findByText("This request expired.")).toBeDefined();
    expect(server.renewals).toEqual([]);
  });
});
