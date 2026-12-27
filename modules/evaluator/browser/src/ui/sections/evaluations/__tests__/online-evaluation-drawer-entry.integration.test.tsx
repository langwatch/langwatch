/**
 * @vitest-environment jsdom
 * @see modules/evaluator/specs/online-evaluation-drawer-address.feature
 */
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const address = vi.hoisted(() => ({
  params: {} as Record<string, string>,
  replaced: [] as string[],
}));

vi.mock("@langwatch/browser-host/drawer", () => ({ useDrawerParams: () => address.params }));
vi.mock("@langwatch/browser-host/use-router", () => ({
  useRouter: () => ({ replace: (href: string) => address.replaced.push(href) }),
}));
vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "proj-1", slug: "web-app" } }),
}));

import { OnlineEvaluationDrawerEntry } from "../online-evaluation-drawer-entry.tsx";

beforeEach(() => {
  address.params = {};
  address.replaced = [];
});
afterEach(cleanup);

describe("<OnlineEvaluationDrawerEntry />", () => {
  /** @scenario "A drawer address of one evaluation lands on its page" */
  it("goes to the evaluation's page", async () => {
    address.params = { monitorId: "monitor_1" };
    const { container } = render(<OnlineEvaluationDrawerEntry open />);
    await waitFor(() =>
      expect(address.replaced).toEqual(["/web-app/online-evaluations/monitor_1"]),
    );
    expect(container).toBeEmptyDOMElement();
  });

  /** @scenario "A drawer address of a new evaluation lands on the templates" */
  it("goes to the templates when no evaluation is named", async () => {
    const { container } = render(<OnlineEvaluationDrawerEntry open />);
    await waitFor(() =>
      expect(address.replaced).toEqual(["/web-app/online-evaluations/templates"]),
    );
    expect(container).toBeEmptyDOMElement();
  });
});
