/** @vitest-environment jsdom */
/**
 * The self-hosted installs list: a number the last report lacks is not a zero.
 * Spec: specs/self-hosting/connected-services/instance-registry.feature
 */
import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { renderWithOpsHost } from "../../../testing.tsx";
import type { SelfHostedInstance } from "../model/self-hosted-instance.ts";
import { InstancesTable } from "../ui/blocks/instances-table.tsx";

const instance = (latestReport: SelfHostedInstance["latestReport"]): SelfHostedInstance => ({
  id: "shi_1",
  instanceId: "inst_aaaaaaaabbbbbbbb",
  firstSeenAt: "2026-10-01T00:00:00.000Z",
  lastSeenAt: "2026-10-15T00:00:00.000Z",
  version: "3.20.1",
  installMethod: "helm",
  chartVersion: null,
  hostname: "langwatch.acme.test",
  environment: null,
  installedAt: null,
  reportSchemaVersion: 3,
  organizationId: null,
  issuedLicenseId: null,
  userEmailDomains: null,
  latestReport,
  optionalMetricsReported: true,
  hostnameReported: true,
  reportCount: 14,
  lastUnknownFields: 0,
  raisedSignals: [],
  organizationName: null,
  activity: "reporting",
});

const renderTable = (latestReport: SelfHostedInstance["latestReport"]) =>
  renderWithOpsHost(
    <InstancesTable instances={[instance(latestReport)]} isLoading={false} onOpen={vi.fn()} />,
  );

describe("<InstancesTable/>", () => {
  describe("given a report that lacks its users and its traces", () => {
    /** @scenario "The list never shows a number an install did not report as zero" */
    it("shows both as not reported beside the numbers it did carry", () => {
      renderTable({ projects: 3, active_users_28d: 6 });

      expect(screen.getByText("users not reported")).toBeTruthy();
      expect(screen.getByText("3 projects")).toBeTruthy();
      expect(screen.getByText("traces not reported")).toBeTruthy();
      expect(screen.getByText("6 active users")).toBeTruthy();
    });
  });

  describe("given a report that lacks its projects and its active users", () => {
    /** @scenario "The list never shows a number an install did not report as zero" */
    it("shows those as not reported, and a reported zero as zero", () => {
      renderTable({ users: 10, traces_28d: 0 });

      expect(screen.getByText("10 users")).toBeTruthy();
      expect(screen.getByText("projects not reported")).toBeTruthy();
      expect(screen.getByText("0").closest("p")?.textContent).toBe("0 traces");
      expect(screen.getByText("active users not reported")).toBeTruthy();
    });
  });
});
