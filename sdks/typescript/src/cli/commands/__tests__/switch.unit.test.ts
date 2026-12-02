/**
 * `langwatch switch` and `langwatch whoami` over a stored multi-organization login: the default
 * project, what the picker offers, and the organization table.
 * Feature: specs/ai-gateway/governance/cli-login-organizations.feature
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PickProject } from "@/cli/utils/defaultProject";
import { setOutputFormat } from "@/cli/utils/errorOutput";
import { loadConfig, saveConfig } from "@/cli/utils/governance/config";

import {
  fixtureLister,
  LANGWATCH,
  multiOrgConfig,
  PROJECTS,
  useTempConfig,
} from "../../utils/__tests__/multiOrgLoginFixture";
import { switchCommand } from "../switch";
import { whoamiCommand } from "../whoami";

/** The visible text of what a `table()` printed, colour codes removed. */
const printed = (spy: { mock: { calls: unknown[][] } }): string =>
  spy.mock.calls
    .map((call) => call.map(String).join(" "))
    .join("\n")
    // oxlint-disable-next-line no-control-regex -- strips ANSI colour codes from captured output
    .replace(/\u001b\[[0-9;]*m/g, "");

describe("langwatch switch", () => {
  let temp: ReturnType<typeof useTempConfig>;
  let logSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    temp = useTempConfig();
    setOutputFormat("text");
    logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    temp.cleanup();
  });

  describe("when given org/project", () => {
    /** @scenario "switch with an argument sets the default without a terminal" */
    it("sets the default project without asking", async () => {
      saveConfig(multiOrgConfig());

      const result = await switchCommand(
        { project: "langwatch/langwatch-app" },
        { listProjects: fixtureLister(), isInteractive: false },
      );
      result?.table();

      expect(loadConfig().default_project).toEqual({
        id: PROJECTS.langwatchApp.id,
        organization_id: LANGWATCH.id,
      });
      expect(printed(logSpy)).toContain("✓ Default project: LangWatch / langwatch-app");
    });
  });

  describe("given a login that reaches only LangWatch", () => {
    const narrowed = () =>
      multiOrgConfig({
        organizations: [LANGWATCH],
        login_reach: { kind: "organizations", organization_ids: [LANGWATCH.id] },
      });

    /** @scenario "switch lists only what the login reaches" */
    it("offers only LangWatch's projects", async () => {
      saveConfig(narrowed());
      let offered: string[] = [];
      const pick: PickProject = async ({ choices }) => {
        offered = choices.map((choice) => choice.value);
        return "langwatch/langy";
      };

      await switchCommand({}, { listProjects: fixtureLister(), pick, isInteractive: true });

      expect(offered).toEqual([
        "langwatch/langwatch-app",
        "langwatch/langy",
        "langwatch/evals-bench",
        "langwatch/rogerio",
      ]);
      expect(loadConfig().default_project?.id).toBe(PROJECTS.langy.id);
    });

    /** @scenario "switch refuses a project outside the login" */
    it("refuses acme/support-agent and keeps the default", async () => {
      saveConfig({
        ...narrowed(),
        default_project: { id: PROJECTS.langy.id, organization_id: LANGWATCH.id },
      });

      await expect(
        switchCommand(
          { project: "acme/support-agent" },
          { listProjects: fixtureLister(), isInteractive: false },
        ),
      ).rejects.toThrow("exit 1");

      expect(printed(errorSpy)).toContain("Error: this login does not reach acme.");
      expect(printed(errorSpy)).toContain("langwatch login");
      expect(loadConfig().default_project?.id).toBe(PROJECTS.langy.id);
    });
  });

  describe("when given --org", () => {
    it("sets the default organization and says how to pick a project there", async () => {
      saveConfig(multiOrgConfig());

      const result = await switchCommand({ org: "acme" }, { listProjects: fixtureLister() });
      result?.table();

      expect(loadConfig().default_organization).toEqual({ id: "org_ac" });
      expect(printed(logSpy)).toContain("✓ Default organization: ACME");
      expect(printed(logSpy)).toContain("langwatch switch acme/support-agent");
    });
  });

  describe("when given --clear", () => {
    it("removes the default", async () => {
      saveConfig(
        multiOrgConfig({
          default_project: { id: PROJECTS.langy.id, organization_id: LANGWATCH.id },
        }),
      );

      await switchCommand({ clear: true }, { listProjects: fixtureLister() });

      expect(loadConfig().default_project).toBeUndefined();
    });
  });
});

describe("langwatch whoami", () => {
  let temp: ReturnType<typeof useTempConfig>;
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    temp = useTempConfig();
    logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    temp.cleanup();
  });

  /** @scenario "whoami lists every organization, his role and the default" */
  it("lists each organization with his role, and names the default and how to change it", async () => {
    saveConfig(
      multiOrgConfig({
        default_project: { id: PROJECTS.codingAgents.id, organization_id: "org_rp" },
      }),
    );

    const result = await whoamiCommand({ listProjects: fixtureLister() });
    result.table();
    const out = printed(logSpy);

    expect(out).toContain("Login:     box, approved 2 Dec 2026, reaches all your organizations");
    expect(out).toContain("Default:   Rogerio Chaves Personal / coding-agents  (langwatch switch)");
    expect(out).toMatch(/LangWatch\s+Admin\s+langwatch-app, langy, evals-bench, rogerio/);
    expect(out).toMatch(/Rogerio Chaves Personal\s+Admin\s+coding-agents {2}← default/);
    expect(out).toMatch(/ACME\s+Member\s+support-agent, rogerio/);
    const data = result.data as { organizations: { slug: string; role: string }[] };
    expect(data.organizations.map((org) => [org.slug, org.role])).toEqual([
      ["langwatch", "ADMIN"],
      ["rogerio-personal", "ADMIN"],
      ["acme", "MEMBER"],
    ]);
    expect(JSON.stringify(result.data)).not.toContain("sk-lw-");
  });
});
