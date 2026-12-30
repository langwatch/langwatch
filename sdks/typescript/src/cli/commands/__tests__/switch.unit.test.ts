/**
 * `langwatch switch` and `langwatch whoami` over a stored multi-organization login: the default
 * project, what the picker offers, and the organization table.
 * Feature: specs/ai-gateway/governance/cli-login-organizations.feature
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PickProject } from "@/cli/utils/defaultProject";
import { setOutputFormat } from "@/cli/utils/errorOutput";
import { stripAnsi } from "@/cli/utils/formatting";
import { loadConfig, saveConfig } from "@/cli/utils/governance/config";

import {
  ACME,
  fixtureLister,
  LANGWATCH,
  multiOrgConfig,
  PERSONAL,
  PROJECTS,
  useTempConfig,
} from "../../utils/__tests__/multiOrgLoginFixture";
import { switchCommand } from "../switch";
import { whoamiCommand } from "../whoami";

/** The visible text of what a `table()` printed, colour codes removed. */
const printed = (spy: { mock: { calls: unknown[][] } }): string =>
  stripAnsi(spy.mock.calls.map((call) => call.map(String).join(" ")).join("\n"));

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
        "langwatch/sam",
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

  describe("when given a bare organization slug", () => {
    /** @scenario "switch with an organization slug sets the default organization" */
    it("sets the default organization when no project has that name", async () => {
      saveConfig(multiOrgConfig());

      const result = await switchCommand(
        { project: "acme" },
        { listProjects: fixtureLister(), isInteractive: false },
      );
      result?.table();

      expect(loadConfig().default_organization).toEqual({ id: "org_ac" });
      expect(printed(logSpy)).toContain("✓ Default organization: ACME");
    });

    it("picks a project of that name over the organization", async () => {
      const lister = fixtureLister({
        [LANGWATCH.id]: [
          ...LANGWATCH.projects!,
          { id: "proj_lw_acme", slug: "acme", name: "acme" },
        ],
        [PERSONAL.id]: PERSONAL.projects!,
        [ACME.id]: ACME.projects!,
      });
      saveConfig(multiOrgConfig());

      await switchCommand({ project: "acme" }, { listProjects: lister, isInteractive: false });

      expect(loadConfig().default_project).toEqual({
        id: "proj_lw_acme",
        organization_id: LANGWATCH.id,
      });
    });

    it("still refuses a name that is neither a project nor an organization", async () => {
      saveConfig(multiOrgConfig());

      await expect(
        switchCommand(
          { project: "globex" },
          { listProjects: fixtureLister(), isInteractive: false },
        ),
      ).rejects.toThrow("exit 1");

      expect(printed(errorSpy)).toContain('no project this login reaches matches "globex"');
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
    expect(out).toContain("Default:   Sam Rivera Personal / coding-agents  (langwatch switch)");
    expect(out).toMatch(/LangWatch\s+Admin\s+langwatch-app, langy, evals-bench, sam/);
    expect(out).toMatch(/Sam Rivera Personal\s+Admin\s+coding-agents {2}← default/);
    expect(out).toMatch(/ACME\s+Member\s+support-agent, sam/);
    const data = result.data as { organizations: { slug: string; role: string }[] };
    expect(data.organizations.map((org) => [org.slug, org.role])).toEqual([
      ["langwatch", "ADMIN"],
      ["sam-personal", "ADMIN"],
      ["acme", "MEMBER"],
    ]);
    expect(JSON.stringify(result.data)).not.toContain("sk-lw-");
  });

  /** @scenario "whoami names the default organization when no project is picked" */
  it("names the default organization when no project is picked", async () => {
    saveConfig(multiOrgConfig({ default_organization: { id: ACME.id } }));

    const result = await whoamiCommand({ listProjects: fixtureLister() });
    result.table();

    expect(printed(logSpy)).toContain("Default:   ACME  (langwatch switch)");
  });
});
