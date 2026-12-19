/**
 * @vitest-environment jsdom
 * The Ops users list's sign-up verdicts (ADR-223) over the real tRPC client, query cache and admin
 * client; only the wire answers: `signUpScreening.*` and the admin users page.
 * @see specs/auth/sign-up-screening.feature
 */
import { createUiQueryClient } from "@langwatch/browser/query-client";
import {
  answeringUiTransport,
  type UiProcedureCall,
  UiProcedureRefusal,
} from "@langwatch/browser/testing-transport";
import type { SignUpReview } from "@langwatch/organization-contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { opsApi } from "../../../behavior/ops-api.ts";
import { fakeOpsHost, renderWithOpsHost, type OpsQuery } from "../../../testing.tsx";
import UsersView from "../ui/sections/users-view.tsx";

const { rows } = (() => {
  const account = (id: string, name: string) => ({
    id,
    name,
    email: `${id}@mail.example`,
    image: null,
    emailVerified: true,
    pendingSsoSetup: false,
    createdAt: "2026-12-04T10:00:00.000Z",
    lastLoginAt: null,
    deactivatedAt: null,
    organizations: [],
    projects: [],
  });
  return { rows: [account("user_sam", "Sam Jones"), account("user_kim", "Kim Lee")] };
})();

/** The admin REST door the users list reads, answering its users page over `fetch`. */
async function adminDoor(url: string, init: { body: string }): Promise<Response> {
  const { resource, method } = JSON.parse(init.body) as {
    resource: string;
    method: string;
  };
  if (url === "/api/admin/user" && resource === "user" && method === "getList")
    return Response.json({ total: rows.length, data: rows });
  throw new Error(`the page called ${resource}/${method}, which this door does not answer`);
}

/** organization's review state as the wire reaches it. */
class ReviewBackend {
  reviews: SignUpReview[] = [
    {
      userId: "user_sam",
      screeningId: "s_sam",
      decision: "unsure",
      underReview: true,
      review: null,
    },
    {
      userId: "user_kim",
      screeningId: "s_kim",
      decision: "allow",
      underReview: false,
      review: null,
    },
  ];
  accepted: string[] = [];
  /** How many reads of the verdicts fail before one answers. */
  failingReads = 0;

  readonly answer = async ({ path, input }: UiProcedureCall): Promise<unknown> => {
    if (path === "signUpScreening.reviews") {
      if (this.failingReads > 0) {
        this.failingReads--;
        // Not retried by the query client, so the page shows it at once.
        throw new UiProcedureRefusal("unreadable_for_test", 422);
      }
      return this.reviews;
    }
    if (path === "signUpScreening.accept") {
      const { userId } = input as { userId: string };
      this.accepted.push(userId);
      this.reviews = this.reviews.map((review) =>
        review.userId === userId ? { ...review, underReview: false, review: "accepted" } : review,
      );
      return { accepted: 1 };
    }
    throw new Error(`the page called ${path}, which this backend does not answer`);
  };
}

let backend: ReviewBackend;
beforeEach(() => {
  backend = new ReviewBackend();
  vi.stubGlobal("fetch", vi.fn(adminDoor));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function renderUsers(query: OpsQuery = {}) {
  const host = fakeOpsHost({ isOpsAdmin: true, query });
  renderWithOpsHost(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <opsApi.Provider
        client={answeringUiTransport(backend.answer)}
        queryClient={createUiQueryClient({ onMutationError: () => void 0 })}
      >
        <UsersView />
      </opsApi.Provider>
    </QueryClientProvider>,
    { host },
  );
  return host;
}

const rowOf = (name: string) => screen.getByText(name).closest("tr")!;

describe("the Ops users list's sign-up check", () => {
  /** @scenario "The Ops users list tints each account by its verdict and tags the ones under review" */
  it("says the checks failed to load, with a Try again that brings them back", async () => {
    backend.failingReads = 1;
    renderUsers();

    expect(await screen.findByText("Couldn't load the sign-up checks")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    await waitFor(() => expect(within(rowOf("Sam Jones")).getByText("Unsure")).toBeVisible());
    expect(screen.queryByText("Couldn't load the sign-up checks")).toBeNull();
  });

  /** @scenario "The Ops users list tints each account by its verdict and tags the ones under review" */
  it("tints each account by its verdict and tags the one under review", async () => {
    renderUsers();

    await waitFor(() => expect(within(rowOf("Sam Jones")).getByText("Unsure")).toBeVisible());
    expect(within(rowOf("Sam Jones")).getByTestId("sign-up-verdict")).toHaveTextContent("Unsure");
    expect(within(rowOf("Sam Jones")).getByText("Under review")).toBeVisible();
    expect(within(rowOf("Kim Lee")).getByTestId("sign-up-verdict")).toHaveTextContent("Allowed");
    expect(within(rowOf("Kim Lee")).queryByText("Under review")).toBeNull();
  });

  /** @scenario "The Ops users list accepts a sign-up from its row or from the Slack link" */
  it("opens Accept from the Slack link, and the tag goes once confirmed", async () => {
    renderUsers({ q: "user_sam", review: "accept" });

    const dialog = await screen.findByRole("dialog", { name: "Accept this sign-up?" });
    expect(dialog).toHaveTextContent("Sam Jones");
    await userEvent.click(within(dialog).getByRole("button", { name: "Accept" }));

    await waitFor(() => expect(backend.accepted).toEqual(["user_sam"]));
    await waitFor(() => expect(within(rowOf("Sam Jones")).queryByText("Under review")).toBeNull());
    expect(within(rowOf("Sam Jones")).getByText("Accepted")).toBeVisible();
  });

  it("says a Slack link's sign-up is already settled rather than opening Accept", async () => {
    const host = renderUsers({ q: "user_kim", review: "accept" });

    await waitFor(() =>
      expect(host.recording.infos).toContainEqual(
        expect.objectContaining({ title: "This sign-up is already settled" }),
      ),
    );
    expect(screen.queryByRole("dialog", { name: "Accept this sign-up?" })).toBeNull();
  });

  /** @scenario "The Ops users list accepts a sign-up from its row or from the Slack link" */
  it("offers Accept and Switch off in the row menu only for an open review", async () => {
    renderUsers();
    await waitFor(() => expect(within(rowOf("Sam Jones")).getByText("Unsure")).toBeVisible());

    await userEvent.click(within(rowOf("Sam Jones")).getByRole("button", { expanded: false }));
    expect(await screen.findByRole("menuitem", { name: /Accept sign-up/ })).toBeVisible();
    expect(screen.getByRole("menuitem", { name: /Switch off/ })).toHaveAttribute(
      "href",
      "/ops/suspensions?suspend=user_sam",
    );
  });
});
