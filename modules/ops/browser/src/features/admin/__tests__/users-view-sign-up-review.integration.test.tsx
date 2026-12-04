/**
 * @vitest-environment jsdom
 * The Ops users list's sign-up verdicts (ADR-219) over the real tRPC client and query cache, with
 * only organization's `signUpScreening.*` answered in memory.
 * @see specs/auth/sign-up-screening.feature
 */
import { createUiQueryClient } from "@langwatch/browser/query-client";
import { answeringUiTransport, type UiProcedureCall } from "@langwatch/browser/testing-transport";
import type { SignUpReview } from "@langwatch/organization-contract";
import { screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { opsApi } from "../../../behavior/ops-api.ts";
import { fakeOpsHost, renderWithOpsHost, type OpsQuery } from "../../../testing.tsx";
import UsersView from "../ui/sections/users-view.tsx";

vi.mock("../behavior/admin-client.ts", () => ({ impersonateUser: vi.fn() }));
vi.mock("../behavior/use-admin-resource.ts", () => ({
  useAdminList: () => ({
    data: { total: rows.length, data: rows },
    isLoading: false,
    isFetching: false,
    error: null,
  }),
  useAdminUpdate: () => ({ mutate: vi.fn(), isPending: false }),
}));

const { rows } = vi.hoisted(() => {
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
});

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

  readonly answer = async ({ path, input }: UiProcedureCall): Promise<unknown> => {
    if (path === "signUpScreening.reviews") return this.reviews;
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
});

function renderUsers(query: OpsQuery = {}) {
  const host = fakeOpsHost({ isOpsAdmin: true, query });
  renderWithOpsHost(
    <opsApi.Provider
      client={answeringUiTransport(backend.answer)}
      queryClient={createUiQueryClient({ onMutationError: () => void 0 })}
    >
      <UsersView />
    </opsApi.Provider>,
    { host },
  );
  return host;
}

const rowOf = (name: string) => screen.getByText(name).closest("tr")!;

describe("the Ops users list's sign-up check", () => {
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
