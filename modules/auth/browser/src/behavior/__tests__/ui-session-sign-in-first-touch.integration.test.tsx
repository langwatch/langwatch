/**
 * Spec: specs/analytics/posthog-campaign-conversion.feature, first touch through every sign-up path
 * @vitest-environment jsdom
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const departures = vi.hoisted(() => ({ to: [] as string[] }));

vi.mock("@langwatch/browser-host/navigation", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  uiLeaveTo: (url: string) => departures.to.push(url),
}));

import type { UiAuthClient } from "@langwatch/auth-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import { useUiSessionReading } from "../ui-session";

const signedOut = createApiFixture<UiAuthClient>(
  { $fetch: () => Promise.resolve({ data: null }) },
  "UiAuthClient",
);

const GOOGLE = encodeURIComponent("https://www.google.com/");

/** Stands in for onboarding's lent carry: the referrer it held from the landing's own load. */
const carryFirstTouch = (path: string) => `${path}&lw_referrer=${GOOGLE}&lw_ft=1`;

function Probe({ carry }: { carry?: (path: string) => string }) {
  useUiSessionReading({ isPublicRoute: false, authClient: signedOut, carryFirstTouch: carry });
  return null;
}

let dispose: (() => void) | undefined;

beforeEach(() => {
  departures.to.length = 0;
});

afterEach(() => {
  dispose?.();
  dispose = void 0;
});

function renderAt({ path, carry }: { path: string; carry?: (path: string) => string }) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(
    [
      {
        path: "/",
        element: (
          <QueryClientProvider client={queryClient}>
            <Probe carry={carry} />
          </QueryClientProvider>
        ),
      },
    ],
    { initialEntries: [path] },
  );
  const view = render(<RouterProvider router={router} />);
  dispose = () => {
    view.unmount();
    router.dispose();
  };
}

describe("given a signed-out visitor who landed from a search engine with a campaign", () => {
  /** @scenario "The sign-in redirect keeps the landing's first touch in its callbackUrl" */
  it("sends them to sign in with the held referrer inside the callbackUrl", async () => {
    renderAt({ path: "/?utm_source=linkedin", carry: carryFirstTouch });

    await waitFor(() => expect(departures.to).toHaveLength(1));
    const callbackUrl = new URL(departures.to[0]!, "https://app.test").searchParams.get(
      "callbackUrl",
    );
    const carried = new URL(callbackUrl!, "https://app.test").searchParams;
    expect(carried.get("utm_source")).toBe("linkedin");
    expect(carried.get("lw_referrer")).toBe("https://www.google.com/");
    expect(carried.get("lw_ft")).toBe("1");
  });

  it("sends the landing address unchanged when no first touch is lent", async () => {
    renderAt({ path: "/?utm_source=linkedin" });

    await waitFor(() => expect(departures.to).toHaveLength(1));
    expect(departures.to[0]).toBe(
      `/auth/signin?callbackUrl=${encodeURIComponent("/?utm_source=linkedin")}`,
    );
  });
});
