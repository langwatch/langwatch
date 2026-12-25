/**
 * @vitest-environment jsdom
 * @see modules/evaluator/specs/evaluator-pages.feature
 */
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it } from "vitest";

import { NavigationHostProvider } from "../../model/navigation-host.ts";
import { StubNavigationHost } from "../../testing.tsx";
import { useActivityTracker } from "../use-activity-tracker.ts";
import { useRecentItems } from "../use-recent-items.ts";

let address = { pathname: "/", search: "" };

function atAddress({ children }: { children: ReactNode }) {
  return (
    <NavigationHostProvider
      value={StubNavigationHost.create({
        ...address,
        project: { id: "proj_1", name: "Web App", slug: "web-app" },
      })}
    >
      {children}
    </NavigationHostProvider>
  );
}

function useVisitedRecents() {
  useActivityTracker();
  return useRecentItems().recentItems;
}

beforeEach(() => localStorage.clear());

describe("what Recent keeps of a visit", () => {
  /** @scenario "A visited evaluator page is kept in Recent" */
  it("keeps an evaluator's page, not the new evaluator page", () => {
    address = { pathname: "/web-app/evaluators/new", search: "?kind=code" };
    const { result, rerender } = renderHook(useVisitedRecents, { wrapper: atAddress });
    expect(result.current).toEqual([]);

    address = { pathname: "/web-app/evaluators/evaluator_1", search: "" };
    rerender();
    expect(result.current).toEqual([
      expect.objectContaining({
        id: "entity-evaluator_1",
        description: "Evaluator",
        path: "/web-app/evaluators/evaluator_1",
      }),
    ]);

    address = { pathname: "/web-app/evaluators/new", search: "" };
    rerender();
    expect(result.current).toHaveLength(1);
  });
});
