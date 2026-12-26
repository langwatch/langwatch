/**
 * @vitest-environment jsdom
 *
 * Spec: specs/traces-v2/search.feature ("A search that ran without a model says so").
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import { fireEvent, render, screen } from "@testing-library/react";
import type React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../../../behavior/use-organization-team-project.ts", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "project-1" } }),
}));

import { useFilterStore } from "../../../../../behavior/explorer.store.ts";
import { SearchFallbackNotice } from "../search-fallback-notice.tsx";

const wrapper: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <DesignSystemProvider forcedTheme="light">{children}</DesignSystemProvider>
);

beforeEach(() => {
  window.localStorage.clear();
  useFilterStore.getState().clearAll();
});

/** Puts a query in the bar and a notice about that same query beside it. */
function noticeFor(
  notice: Partial<NonNullable<ReturnType<typeof useFilterStore.getState>["searchNotice"]>> = {},
) {
  useFilterStore.getState().applyQueryText('eval:"frustrated users"');
  useFilterStore.getState().recordSearchNotice({
    projectId: "project-1",
    query: useFilterStore.getState().queryText,
    interpretedAs: "instant_eval",
    modelTrouble: "model_failed",
    modelErrorCode: "ai_query_provider_error",
    ...notice,
  });
}

describe("given a judgement ran on the sentence as typed", () => {
  describe("when the strip renders", () => {
    /** @scenario "A judge question no model could write is judged as typed" */
    /** @scenario "A search that ran without a model says so" */
    it("names the reading, the code it failed with, and offers the model settings", () => {
      noticeFor();
      render(<SearchFallbackNotice />, { wrapper });

      expect(screen.getByRole("status")).toHaveTextContent(
        "Interpreted as an Instant Eval. The search model failed (ai_query_provider_error), so your words are judged as typed.",
      );
      expect(screen.getByRole("link", { name: "Configure models" })).toHaveAttribute(
        "href",
        "/settings/model-providers",
      );
    });

    /** @scenario "A refused key says so, and where to look" */
    it("on a sentence read as a phrase, says it was not read as a question and points at the key", () => {
      noticeFor({ interpretedAs: "free_text", modelTrouble: "key_refused" });
      render(<SearchFallbackNotice />, { wrapper });
      expect(screen.getByRole("status").textContent).toContain(
        "Interpreted as a phrase. The search model refused the key (ai_query_provider_error), so your words are matched as typed. The sentence was not read as a question. Check that the default model's key still works in Settings > Model providers.",
      );
    });

    /** @scenario "A question that was read as an Instant Eval never says it was not read" */
    it("on an Instant Eval, points at the key without saying the sentence was not read", () => {
      noticeFor({ modelTrouble: "key_refused" });
      render(<SearchFallbackNotice />, { wrapper });
      const text = screen.getByRole("status").textContent ?? "";
      expect(text).toContain("Check that the default model's key still works");
      expect(text).not.toContain("not read as a question");
    });

    /** @scenario "A server error or rate limit does not blame the key" */
    it("on any other provider failure, says to try again and does not blame the key", () => {
      noticeFor({ interpretedAs: "free_text", modelTrouble: "model_failed" });
      render(<SearchFallbackNotice />, { wrapper });
      const text = screen.getByRole("status").textContent ?? "";
      expect(text).toContain("The search model failed (ai_query_provider_error)");
      expect(text).toContain("Try again.");
      expect(text).not.toContain("key");
    });

    it("says no model is connected when that is the problem", () => {
      noticeFor({ modelTrouble: "no_model", modelErrorCode: undefined });
      render(<SearchFallbackNotice />, { wrapper });
      expect(screen.getByRole("status")).toHaveTextContent(
        "Interpreted as an Instant Eval. No model is connected for search, so your words are judged as typed.",
      );
    });

    it("says only that the model failed when the failure carried no code", () => {
      noticeFor({ modelErrorCode: undefined });
      render(<SearchFallbackNotice />, { wrapper });
      expect(screen.getByRole("status")).toHaveTextContent(
        "The search model failed, so your words are judged as typed.",
      );
    });
  });

  describe("when the button is dismissed", () => {
    /** @scenario "The way to fix it can be dismissed" */
    it("keeps what the search was read as, and stays dismissed on the next search", () => {
      noticeFor();
      const first = render(<SearchFallbackNotice />, { wrapper });

      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
      expect(screen.getByRole("status")).toHaveTextContent("Interpreted as");
      expect(screen.queryByRole("link", { name: "Configure models" })).toBeNull();

      first.unmount();
      noticeFor();
      render(<SearchFallbackNotice />, { wrapper });
      expect(screen.queryByRole("link", { name: "Configure models" })).toBeNull();
    });
  });
});

describe("given the query moved on from the notice", () => {
  describe("when the strip renders", () => {
    it("shows nothing", () => {
      noticeFor();
      useFilterStore.getState().applyQueryText("status:error");
      render(<SearchFallbackNotice />, { wrapper });
      expect(screen.queryByRole("status")).toBeNull();
    });
  });
});

describe("given a phrase search that another route fell back to", () => {
  describe("when the strip renders", () => {
    /** @scenario "Without a classifier or a model the words are searched as a phrase" */
    it("names the phrase reading", () => {
      useFilterStore.getState().applyQueryText('"frustrated users"');
      useFilterStore.getState().recordSearchNotice({
        projectId: "project-1",
        query: useFilterStore.getState().queryText,
        interpretedAs: "free_text",
        modelTrouble: "no_model",
      });
      render(<SearchFallbackNotice />, { wrapper });
      expect(screen.getByRole("status")).toHaveTextContent(
        "Interpreted as a phrase. No model is connected for search, so your words are matched as typed.",
      );
    });
  });
});
