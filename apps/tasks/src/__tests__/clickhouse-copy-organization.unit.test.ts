/**
 * The copy task's flags. Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 */
import { describe, expect, it } from "vitest";

import {
  parseCopyOrganizationArguments,
  readLimitSettingsOf,
} from "../clickhouse-copy-organization.arguments.ts";

describe("given clickhouse-copy-organization with an organization and a label", () => {
  describe("when the arguments are parsed", () => {
    /** @scenario "The task is a dry run unless told otherwise" */
    it("is a dry run", () => {
      expect(parseCopyOrganizationArguments(["--org", "org_1", "--label", "acme"])).toEqual({
        organizationId: "org_1",
        label: "acme",
        dryRun: true,
        since: undefined,
        until: undefined,
        excluded: [],
        replaceExisting: false,
        maxThreads: 2,
        maxReadMibPerSecond: 50,
        maxMemoryMib: 1024,
        maxServerMemoryPercent: 80,
        minFreeDiskPercent: 10,
      });
    });

    /** @scenario "The copy takes little of the shared server unless told otherwise" */
    it("takes another part of the server's memory, and lifts one given 0", () => {
      const partOf = (flag: string) =>
        parseCopyOrganizationArguments(["--org", "o", "--label", "a", flag]).maxServerMemoryPercent;

      expect(partOf("--max-server-memory-percent=60")).toBe(60);
      expect(partOf("--max-server-memory-percent=0")).toBe(0);
    });

    /** @scenario "The copy takes little of the shared server unless told otherwise" */
    it("limits threads, disk reads and memory by default, takes other limits, and lifts one given 0", () => {
      const limits = (...flags: string[]) =>
        readLimitSettingsOf(
          parseCopyOrganizationArguments(["--org", "o", "--label", "a", ...flags]),
        );

      expect(limits()).toEqual({
        max_threads: 2,
        max_local_read_bandwidth: "52428800",
        max_memory_usage: "1073741824",
      });
      expect(
        limits("--max-threads=8", "--max-read-mib-per-second=200", "--max-memory-mib=512"),
      ).toEqual({
        max_threads: 8,
        max_local_read_bandwidth: "209715200",
        max_memory_usage: "536870912",
      });
      expect(
        limits("--max-threads=0", "--max-read-mib-per-second=0", "--max-memory-mib=0"),
      ).toEqual({});
      expect(() => limits("--max-threads=fast")).toThrow(
        expect.objectContaining({ code: "limit_not_a_whole_number" }),
      );
    });

    /** @scenario "The task is a dry run unless told otherwise" */
    it("writes with --dry-run=false and keeps its window", () => {
      expect(
        parseCopyOrganizationArguments([
          "--org=org_1",
          "--label=acme",
          "--dry-run=false",
          "--since=2026-12-18T10:00:00Z",
          "--until=2026-12-18T12:00:00Z",
          "--exclude=trace_analytics_rollup, evaluation_analytics_rollup",
        ]),
      ).toMatchObject({
        dryRun: false,
        since: "2026-12-18T10:00:00Z",
        until: "2026-12-18T12:00:00Z",
        excluded: ["trace_analytics_rollup", "evaluation_analytics_rollup"],
      });
    });

    /** @scenario "The task is a dry run unless told otherwise" */
    it("refuses a missing label, a dry-run value other than true or false, and a bad time", () => {
      expect(() => parseCopyOrganizationArguments(["--org", "org_1"])).toThrow(/Usage/);
      expect(() =>
        parseCopyOrganizationArguments(["--org", "o", "--label", "a", "--dry-run=no"]),
      ).toThrow(/true or false/);
      expect(() =>
        parseCopyOrganizationArguments(["--org", "o", "--label", "a", "--since", "yesterday"]),
      ).toThrow(/--since is not an ISO time/);
    });
  });
});

describe("given the tasks executable", () => {
  describe("when it is started with clickhouse-copy-organization", () => {
    // main.ts loads every task module, which takes seconds on a busy runner.
    /** @scenario "The task is a dry run unless told otherwise" */
    it("runs the command itself instead of looking for a module task", async () => {
      const { isModuleTaskName } = await import("../main.ts");

      expect(isModuleTaskName("clickhouse-copy-organization")).toBe(false);
      expect(isModuleTaskName("clickhouse-copy-organization-back")).toBe(false);
      expect(isModuleTaskName("lwql-provision")).toBe(false);
      expect(isModuleTaskName("some-module-task")).toBe(true);
    }, 60_000);
  });
});

describe("given clickhouse-copy-organization-back with an organization and a label", () => {
  const back = (args: string[]) => parseCopyOrganizationArguments(args, { direction: "back" });

  describe("when the arguments are parsed", () => {
    /** @scenario "The copy back is a dry run that refuses old rows on shared unless told to replace them" */
    it("is a dry run that keeps the organization's old rows on shared unless told to replace them", () => {
      expect(back(["--org", "org_1", "--label", "acme"])).toMatchObject({
        dryRun: true,
        replaceExisting: false,
      });
      expect(
        back(["--org", "org_1", "--label", "acme", "--dry-run=false", "--replace-existing"]),
      ).toMatchObject({ dryRun: false, replaceExisting: true });
    });

    /** @scenario "The copy back is a dry run that refuses old rows on shared unless told to replace them" */
    it("refuses --replace-existing with a window, and on the copy to the organization's server", () => {
      expect(() =>
        back(["--org", "o", "--label", "a", "--replace-existing", "--since=2026-12-18T10:00:00Z"]),
      ).toThrow(expect.objectContaining({ code: "replace_existing_with_window" }));
      expect(() =>
        parseCopyOrganizationArguments(["--org", "o", "--label", "a", "--replace-existing"]),
      ).toThrow(expect.objectContaining({ code: "ERR_PARSE_ARGS_UNKNOWN_OPTION" }));
    });
  });
});
