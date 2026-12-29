/**
 * @vitest-environment jsdom
 *
 * Spec: specs/traces-v2/instant-eval-search.feature ("A sentence that would have been an Instant
 * Eval says the free allowance is used up").
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { render, screen } from "@testing-library/react";
import type React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../../../behavior/use-organization-team-project.ts", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "project-1" } }),
}));

const access = vi.hoisted(() => ({
  isAvailable: false,
  optInOffer: "payment_required" as string | undefined,
}));
vi.mock("../../../../../features/instant-eval/behavior/use-instant-eval-access.ts", () => ({
  useInstantEvalAccess: () => ({
    isAvailable: access.isAvailable,
    optInOffer: access.optInOffer,
    viaConnect: false,
  }),
}));

import { useFilterStore } from "../../../../../behavior/explorer.store.ts";
import { UPGRADE_HREF } from "../../instant-eval-refusal-popover.tsx";
import { InstantEvalPaymentNotice } from "../instant-eval-payment-notice.tsx";

const wrapper: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <DesignSystemProvider forcedTheme="light">{children}</DesignSystemProvider>
);

/** A searched sentence in the bar, marked as one that would have been an Instant Eval. */
function searchedWhileUnavailable() {
  useFilterStore.getState().applyQueryText('"is the user annoyed"');
  useFilterStore.getState().recordInstantEvalPaymentNotice({
    projectId: "project-1",
    query: useFilterStore.getState().queryText,
  });
}

beforeEach(() => {
  access.isAvailable = false;
  access.optInOffer = "payment_required";
  useFilterStore.getState().clearAll();
  useFilterStore.setState({ instantEvalPaymentNotice: null });
});

describe("given a sentence that would have been an Instant Eval was searched while nothing pays", () => {
  describe("when the strip renders", () => {
    /** @scenario "A sentence that would have been an Instant Eval says the free allowance is used up" */
    it("says in one line it was searched rather than judged, and links Plan & billing", () => {
      searchedWhileUnavailable();
      render(<InstantEvalPaymentNotice canManageBilling />, { wrapper });

      expect(screen.getByRole("status")).toHaveTextContent(
        "That reads like an Instant Eval, but your free allowance is used up, so it was searched instead.",
      );
      expect(screen.getByRole("link", { name: "Plan & billing" })).toHaveAttribute(
        "href",
        UPGRADE_HREF,
      );
    });

    it("is one link, with no button nested inside it", () => {
      searchedWhileUnavailable();
      render(<InstantEvalPaymentNotice canManageBilling />, { wrapper });
      const link = screen.getByRole("link", { name: "Plan & billing" });
      expect(link.querySelector("button")).toBeNull();
      expect(link.closest("button")).toBeNull();
    });
  });

  describe("when the reader is a member who can't change the plan", () => {
    /** @scenario "A member past the free allowance is told to ask an admin, never sent to Plan & billing" */
    it("asks them to ask an admin, with no Plan & billing link", () => {
      searchedWhileUnavailable();
      render(<InstantEvalPaymentNotice />, { wrapper });

      expect(screen.getByRole("status")).toHaveTextContent(
        "searched instead. Ask an organization admin for a paid plan.",
      );
      expect(screen.queryByRole("link", { name: "Plan & billing" })).toBeNull();
    });
  });

  describe.each(["contact_us", "not_in_license", undefined])("when the offer is %s", (offer) => {
    /** @scenario "A sentence that would have been an Instant Eval says the free allowance is used up" */
    it("shows nothing, since paying would not turn them on", () => {
      access.optInOffer = offer;
      searchedWhileUnavailable();
      render(<InstantEvalPaymentNotice />, { wrapper });
      expect(screen.queryByTestId("instant-eval-payment-notice")).toBeNull();
    });
  });

  describe("when the organization has since paid", () => {
    /** @scenario "A sentence that would have been an Instant Eval says the free allowance is used up" */
    it("shows nothing", () => {
      access.optInOffer = undefined;
      searchedWhileUnavailable();
      render(<InstantEvalPaymentNotice />, { wrapper });
      expect(screen.queryByTestId("instant-eval-payment-notice")).toBeNull();
    });
  });

  describe("when the bar has moved on to another query", () => {
    /** @scenario "A sentence that would have been an Instant Eval says the free allowance is used up" */
    it("shows nothing", () => {
      searchedWhileUnavailable();
      useFilterStore.getState().applyQueryText("status:error");
      render(<InstantEvalPaymentNotice />, { wrapper });
      expect(screen.queryByTestId("instant-eval-payment-notice")).toBeNull();
    });
  });
});
