/**
 * @vitest-environment jsdom
 *
 * Spec: specs/traces-v2/instant-eval-search.feature ("A sentence that would have been an Instant
 * Eval says Instant Evals are off").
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
  optInOffer: "enable" as string | undefined,
}));
vi.mock("../../../../../features/instant-eval/behavior/use-instant-eval-access.ts", () => ({
  useInstantEvalAccess: () => ({
    isAvailable: access.isAvailable,
    optInOffer: access.optInOffer,
    viaConnect: false,
  }),
}));

import { useFilterStore } from "../../../../../behavior/explorer.store.ts";
import { InstantEvalOffNotice } from "../instant-eval-off-notice.tsx";

const wrapper: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <DesignSystemProvider forcedTheme="light">{children}</DesignSystemProvider>
);

/** A searched sentence in the bar, marked as one that would have been an Instant Eval. */
function searchedWhileOff() {
  useFilterStore.getState().applyQueryText('"is the user annoyed"');
  useFilterStore.getState().recordInstantEvalOffNotice({
    projectId: "project-1",
    query: useFilterStore.getState().queryText,
  });
}

beforeEach(() => {
  access.isAvailable = false;
  access.optInOffer = "enable";
  useFilterStore.getState().clearAll();
  useFilterStore.setState({ instantEvalOffNotice: null });
});

describe("given a sentence that would have been an Instant Eval was searched while they are off", () => {
  describe("when the reader may turn them on", () => {
    /** @scenario "A sentence that would have been an Instant Eval says Instant Evals are off" */
    it("says it was searched rather than judged and links to the switch in Settings", () => {
      searchedWhileOff();
      render(<InstantEvalOffNotice />, { wrapper });

      expect(screen.getByRole("status")).toHaveTextContent(
        "That reads like an Instant Eval, but Instant Evals are off for your organization, so it was searched rather than judged.",
      );
      expect(screen.getByRole("link", { name: "Turn on Instant Evals" })).toHaveAttribute(
        "href",
        "/settings/model-providers#instant-evals",
      );
    });
  });

  describe("when the reader may not", () => {
    /** @scenario "A sentence that would have been an Instant Eval says Instant Evals are off" */
    it("tells them to ask an organization admin and offers no link", () => {
      access.optInOffer = "ask_admin";
      searchedWhileOff();
      render(<InstantEvalOffNotice />, { wrapper });

      expect(screen.getByRole("status")).toHaveTextContent(
        "Ask an organization admin to turn them on.",
      );
      expect(screen.queryByRole("link")).toBeNull();
    });
  });

  describe.each(["contact_us", "not_in_license", undefined])("when the offer is %s", (offer) => {
    /** @scenario "A sentence that would have been an Instant Eval says Instant Evals are off" */
    it("shows nothing, since no switch of the organization's turns them on", () => {
      access.optInOffer = offer;
      searchedWhileOff();
      render(<InstantEvalOffNotice />, { wrapper });
      expect(screen.queryByTestId("instant-eval-off-notice")).toBeNull();
    });
  });

  describe("when Instant Evals have since been turned on", () => {
    /** @scenario "A sentence that would have been an Instant Eval says Instant Evals are off" */
    it("shows nothing, since they are no longer off", () => {
      access.isAvailable = true;
      searchedWhileOff();
      render(<InstantEvalOffNotice />, { wrapper });
      expect(screen.queryByTestId("instant-eval-off-notice")).toBeNull();
    });
  });

  describe("when the admin's link is rendered", () => {
    it("is one link, with no button nested inside it", () => {
      searchedWhileOff();
      render(<InstantEvalOffNotice />, { wrapper });
      const link = screen.getByRole("link", { name: "Turn on Instant Evals" });
      expect(link.querySelector("button")).toBeNull();
      expect(link.closest("button")).toBeNull();
    });
  });

  describe("when the bar has moved on to another query", () => {
    /** @scenario "A sentence that would have been an Instant Eval says Instant Evals are off" */
    it("shows nothing", () => {
      searchedWhileOff();
      useFilterStore.getState().applyQueryText("status:error");
      render(<InstantEvalOffNotice />, { wrapper });
      expect(screen.queryByTestId("instant-eval-off-notice")).toBeNull();
    });
  });
});
