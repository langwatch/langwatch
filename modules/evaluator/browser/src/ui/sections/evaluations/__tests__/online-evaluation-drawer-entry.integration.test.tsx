/**
 * @vitest-environment jsdom
 * @see modules/evaluator/specs/online-evaluation-drawer-address.feature
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

const address = vi.hoisted(() => ({
  params: {} as Record<string, string>,
  flag: undefined as boolean | undefined,
  replaced: [] as string[],
}));

vi.mock("@langwatch/browser-host/drawer", () => ({ useDrawerParams: () => address.params }));
vi.mock("@langwatch/browser-host/feature-flag", () => ({
  useUiFlags: () => ({ flag: () => address.flag }),
}));
vi.mock("@langwatch/browser-host/use-router", () => ({
  useRouter: () => ({ replace: (href: string) => address.replaced.push(href) }),
}));
vi.mock("@langwatch/browser-host/use-organization-team-project", () => ({
  useOrganizationTeamProject: () => ({ project: { id: "proj-1", slug: "web-app" } }),
}));
vi.mock("../online-evaluation-drawer.tsx", () => ({
  OnlineEvaluationDrawer: () => <div data-testid="old-drawer" />,
}));

import { OnlineEvaluationDrawerEntry } from "../online-evaluation-drawer-entry.tsx";

beforeEach(() => {
  address.params = {};
  address.flag = undefined;
  address.replaced = [];
});
afterEach(cleanup);

describe("<OnlineEvaluationDrawerEntry />", () => {
  /** @scenario "A drawer address of one evaluation lands on its page" */
  it("goes to the evaluation's page with the editor on", async () => {
    address.flag = true;
    address.params = { monitorId: "monitor_1" };
    render(<OnlineEvaluationDrawerEntry open />);
    await waitFor(() =>
      expect(address.replaced).toEqual(["/web-app/online-evaluations/monitor_1"]),
    );
    expect(screen.queryByTestId("old-drawer")).toBeNull();
  });

  /** @scenario "A drawer address of a new evaluation lands on the templates" */
  it("goes to the templates when no evaluation is named", async () => {
    address.flag = true;
    render(<OnlineEvaluationDrawerEntry open />);
    await waitFor(() =>
      expect(address.replaced).toEqual(["/web-app/online-evaluations/templates"]),
    );
    expect(screen.queryByTestId("old-drawer")).toBeNull();
  });

  /** @scenario "Without the flag the drawer opens" */
  it("opens the drawer with the editor off", () => {
    address.flag = false;
    render(<OnlineEvaluationDrawerEntry open monitorId="monitor_1" />);
    expect(screen.getByTestId("old-drawer")).toBeInTheDocument();
    expect(address.replaced).toEqual([]);
  });

  /** @scenario "Nothing opens until the flag has answered" */
  it("waits for the flag", () => {
    render(<OnlineEvaluationDrawerEntry open monitorId="monitor_1" />);
    expect(screen.queryByTestId("old-drawer")).toBeNull();
    expect(address.replaced).toEqual([]);
  });
});
