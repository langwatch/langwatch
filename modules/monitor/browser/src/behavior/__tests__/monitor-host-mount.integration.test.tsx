/**
 * @vitest-environment jsdom
 * @see modules/monitor/specs/evaluator-editor.feature
 */
import { getFlowCallbacks } from "@langwatch/browser-host/drawer";
import { AddDatasetRecordDrawerToken } from "@langwatch/trace-client";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useMonitorHost } from "../../model/monitor-host.ts";
import MonitorHostMount from "../monitor-host-mount.tsx";

const drawer = vi.hoisted(() => ({ openDrawer: vi.fn(), closeDrawer: vi.fn() }));
const scopeHost = vi.hoisted(() => ({
  project: () => ({ id: "project-1", slug: "project-1" }),
  organization: () => ({ id: "organization-1" }),
}));

vi.mock("@langwatch/browser-host/drawer", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useDrawer: () => drawer,
}));
vi.mock("@langwatch/browser-host/capabilities", () => ({
  useUiHostServices: () => ({ session: {}, navigation: {}, route: {}, feedback: {} }),
  useUiCopyTargets: () => ({}),
  useUiScope: () => ({ scopeHost: () => scopeHost }),
}));
vi.mock("@langwatch/browser-host/feature-flag", () => ({
  useUiFlags: () => ({ flag: () => false }),
}));

const ROWS = [{ input: "Where is my order?", output: "It ships today." }];

function AddButton() {
  const host = useMonitorHost();
  return <button onClick={() => host.addToDataset(ROWS)}>Add</button>;
}

afterEach(() => vi.clearAllMocks());

describe("adding rows to a dataset", () => {
  /** @scenario "The rows are kept while a dataset is made for them" */
  it("opens the drawer with the rows kept for the whole flow, out of the address", async () => {
    render(
      <MonitorHostMount>
        <AddButton />
      </MonitorHostMount>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(drawer.openDrawer).toHaveBeenCalledWith(
      AddDatasetRecordDrawerToken,
      { isFromRows: true },
      { resetStack: true },
    );
    expect(getFlowCallbacks(AddDatasetRecordDrawerToken)?.readRows?.()).toBe(ROWS);
  });
});
