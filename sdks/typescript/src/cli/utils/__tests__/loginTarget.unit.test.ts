/**
 * Where a command runs under one login that reaches several organizations: the project, the
 * organization, the key, and the refusals that say what to do.
 * Feature: specs/ai-gateway/governance/cli-login-organizations.feature
 */
import { describe, expect, it } from "vitest";

import { askDefaultProjectAfterLogin, type PickProject } from "../defaultProject";
import type { LoginOrganization } from "../governance/config";
import {
  type LoginTarget,
  LoginTargetError,
  type LoginTargetRequest,
  projectLabel,
  resolveLoginTarget,
} from "../loginTarget";
import {
  ACME,
  fixtureLister,
  KEYS,
  LANGWATCH,
  multiOrgConfig,
  PERSONAL,
  PROJECTS,
} from "./multiOrgLoginFixture";

const labelOf = (target: LoginTarget): string =>
  projectLabel({ organization: target.organization, project: target.project! });

const refusal = async (request: LoginTargetRequest): Promise<LoginTargetError> => {
  try {
    await resolveLoginTarget(request);
  } catch (err) {
    if (err instanceof LoginTargetError) return err;
    throw err;
  }
  throw new Error("expected the target to be refused");
};

const fullText = (error: LoginTargetError): string => [error.message, ...error.lines].join("\n");

/** A lister that refuses ACME and answers the rest from the fixture. */
const failingAcme = () => {
  const lister = fixtureLister();
  const failing = (async (org: LoginOrganization) => {
    if (org.id === ACME.id) {
      lister.calls.push(org.id);
      throw new Error("offline");
    }
    return lister(org);
  }) as typeof lister;
  failing.calls = lister.calls;
  return failing;
};

describe("resolveLoginTarget()", () => {
  describe("given a login that reaches only one project", () => {
    /** @scenario "A login that reaches one project uses it" */
    it("runs a project command there without --project", async () => {
      const cfg = multiOrgConfig({
        organizations: [PERSONAL],
        login_reach: { kind: "projects", project_ids: [PROJECTS.codingAgents.id] },
      });

      const target = await resolveLoginTarget({
        cfg,
        scope: "project",
        listProjects: fixtureLister(),
      });

      expect(labelOf(target)).toBe("Sam Rivera Personal / coding-agents");
      expect(target.apiKey).toBe(KEYS.personal);
    });
  });

  describe("given the default project is langwatch/langwatch-app", () => {
    const cfg = () =>
      multiOrgConfig({
        default_project: { id: PROJECTS.langwatchApp.id, organization_id: LANGWATCH.id },
      });

    /** @scenario "The project a command runs in" */
    it.each([
      {
        flag: "sam-personal/coding-agents",
        env: "langy",
        project: "Sam Rivera Personal / coding-agents",
        key: KEYS.personal,
      },
      { flag: "", env: "langy", project: "LangWatch / langy", key: KEYS.langwatch },
      { flag: "", env: "", project: "LangWatch / langwatch-app", key: KEYS.langwatch },
    ])(
      "runs in $project with --project '$flag' and LANGWATCH_PROJECT_ID '$env'",
      async ({ flag, env, project, key }) => {
        const target = await resolveLoginTarget({
          cfg: cfg(),
          // `--project` over LANGWATCH_PROJECT_ID, as the credential resolver picks them.
          project: flag || env || undefined,
          scope: "project",
          listProjects: fixtureLister(),
        });

        expect(labelOf(target)).toBe(project);
        expect(target.apiKey).toBe(key);
      },
    );
  });

  describe("when --project names a slug two organizations hold", () => {
    /** @scenario "A slug in two organizations is refused with the matches" */
    it("refuses with the matches and the org/project spelling", async () => {
      const error = await refusal({
        cfg: multiOrgConfig(),
        project: "sam",
        scope: "project",
        listProjects: fixtureLister(),
      });

      expect(error.code).toBe("project_ambiguous");
      expect(error.message).toContain("matches 2 projects: langwatch/sam, acme/sam");
      expect(fullText(error)).toContain("--project langwatch/sam");
    });
  });

  describe("when --org names an organization", () => {
    /** @scenario "--org runs an organization command in that organization" */
    it("carries that organization's key", async () => {
      const target = await resolveLoginTarget({
        cfg: multiOrgConfig(),
        organization: "sam-personal",
        scope: "project",
        listProjects: fixtureLister(),
      });

      expect(target.organization.id).toBe(PERSONAL.id);
      expect(target.apiKey).toBe(KEYS.personal);
    });

    it("carries that organization's key for an organization command too", async () => {
      const target = await resolveLoginTarget({
        cfg: multiOrgConfig(),
        organization: "acme",
        scope: "organization",
        listProjects: fixtureLister(),
      });

      expect(target.organization.id).toBe(ACME.id);
      expect(target.apiKey).toBe(KEYS.acme);
    });
  });

  describe("when --org and --project name different organizations", () => {
    /** @scenario "--org and a project from another organization are refused" */
    it("refuses before any request", async () => {
      const lister = fixtureLister();

      const error = await refusal({
        cfg: multiOrgConfig(),
        organization: "acme",
        project: "langwatch/langy",
        scope: "project",
        listProjects: lister,
      });

      expect(error.code).toBe("organization_mismatch");
      expect(error.message).toBe("langy is in LangWatch, not ACME.");
      expect(lister.calls).toEqual([]);
    });
  });

  describe("given the login lost ACME", () => {
    /** @scenario "The CLI says when he is no longer a member of an organization" */
    it("says he is no longer a member and where the login still works", async () => {
      const error = await refusal({
        cfg: multiOrgConfig({
          organizations: [LANGWATCH, PERSONAL],
          removed_organizations: [
            { id: ACME.id, name: "ACME", slug: "acme", reason: "offboarded" },
          ],
        }),
        project: "acme/support-agent",
        scope: "project",
        listProjects: fixtureLister(),
      });

      expect(error.code).toBe("organization_removed");
      expect(error.message).toBe("you are no longer a member of ACME.");
      expect(fullText(error)).toContain(
        "Your login still works in LangWatch and Sam Rivera Personal.",
      );
      expect(fullText(error)).toContain("Logging in again won't help.");
    });

    /** @scenario "The CLI says an organization admin removed the login's access" */
    it("says an ACME admin removed the access when they revoked it", async () => {
      const error = await refusal({
        cfg: multiOrgConfig({
          organizations: [LANGWATCH, PERSONAL],
          removed_organizations: [{ id: ACME.id, name: "ACME", slug: "acme", reason: "revoked" }],
        }),
        project: "acme/support-agent",
        scope: "project",
        listProjects: fixtureLister(),
      });

      expect(error.code).toBe("organization_removed");
      expect(error.message).toBe("an ACME admin removed this login's access to ACME.");
      expect(fullText(error)).toContain("It still works in LangWatch and Sam Rivera Personal.");
    });

    /** @scenario "The CLI says how long an organization's session lasted" */
    it("says ACME ended the session after its 30-day limit", async () => {
      const error = await refusal({
        cfg: multiOrgConfig({
          organizations: [LANGWATCH, PERSONAL],
          removed_organizations: [
            { id: ACME.id, name: "ACME", slug: "acme", reason: "expired", session_limit_days: 30 },
          ],
        }),
        project: "acme/support-agent",
        scope: "project",
        listProjects: fixtureLister(),
      });

      expect(error.message).toBe(
        "ACME ended this login's session there after 30 days, its session limit.",
      );
      expect(fullText(error)).toContain("Run `langwatch login` to reach ACME again.");
    });
  });

  describe("given a login narrowed to LangWatch", () => {
    /** @scenario "The fix for a narrowed login is one command" */
    it("says which login it is, what it reaches, and to run langwatch login", async () => {
      const error = await refusal({
        cfg: multiOrgConfig({
          organizations: [LANGWATCH],
          login_reach: { kind: "organizations", organization_ids: [LANGWATCH.id] },
        }),
        project: "acme/support-agent",
        scope: "project",
        listProjects: fixtureLister(),
      });

      expect(error.code).toBe("outside_login");
      expect(error.message).toBe("this login does not reach acme.");
      expect(error.lines[0]).toBe("You approved it for LangWatch only (box, 2 Dec 2026).");
      expect(error.lines).toContain("  langwatch login");
    });
  });

  describe("given a login of seven projects and no default", () => {
    describe("given no terminal", () => {
      /** @scenario "Without a terminal the CLI saves no default and does not wait" */
      it("ends the login without asking and leaves no default", async () => {
        const cfg = multiOrgConfig();
        let asked = 0;
        const pick: PickProject = async () => {
          asked++;
          return undefined;
        };

        const outcome = await askDefaultProjectAfterLogin({ cfg, isInteractive: false, pick });

        expect(outcome).toBe("skipped");
        expect(asked).toBe(0);
        expect(cfg.default_project).toBeUndefined();
      });

      it("fails a project command, listing langwatch switch and --project examples", async () => {
        const error = await refusal({
          cfg: multiOrgConfig(),
          scope: "project",
          listProjects: fixtureLister(),
          commandLine: "langwatch traces search",
        });

        expect(error.code).toBe("project_needed");
        expect(error.lines).toContain("  langwatch switch");
        expect(error.lines).toContain(
          "  langwatch traces search --project langwatch/langwatch-app",
        );
        expect(error.lines[0]).toBe("Your login reaches 7 projects. Pick one for this command:");
      });
    });

    describe("given a terminal", () => {
      /** @scenario "The CLI asks for a default once when the login reaches more than one project" */
      it("asks once and saves the pick as the default", async () => {
        const cfg = multiOrgConfig();
        const offered: string[][] = [];
        const pick: PickProject = async ({ choices }) => {
          offered.push(choices.map((choice) => choice.value));
          return "sam-personal/coding-agents";
        };

        const outcome = await askDefaultProjectAfterLogin({ cfg, isInteractive: true, pick });

        expect(outcome).toBe("picked");
        expect(offered).toHaveLength(1);
        expect(offered[0]).toHaveLength(7);
        expect(cfg.default_project).toEqual({
          id: PROJECTS.codingAgents.id,
          organization_id: PERSONAL.id,
        });
      });
    });
  });

  describe("given an organization command and no default", () => {
    it("lists the organizations to pick from", async () => {
      const error = await refusal({
        cfg: multiOrgConfig(),
        scope: "organization",
        listProjects: fixtureLister(),
      });

      expect(error.code).toBe("organization_needed");
      expect(error.lines).toContain("  --org acme   (ACME)");
    });

    it("answers a machine-local command in the home organization", async () => {
      const target = await resolveLoginTarget({
        cfg: multiOrgConfig(),
        scope: "elsewhere",
        listProjects: fixtureLister(),
      });

      expect(target.organization.id).toBe(LANGWATCH.id);
      expect(target.project?.id).toBe(PROJECTS.langwatchSam.id);
    });
  });

  describe("when the index misses the named project", () => {
    it("lists the organizations again before refusing", async () => {
      const cfg = multiOrgConfig({
        organizations: [{ ...LANGWATCH, projects: [] }, PERSONAL, ACME],
      });
      const lister = fixtureLister();

      const target = await resolveLoginTarget({
        cfg,
        project: "langy",
        scope: "project",
        listProjects: lister,
      });

      expect(target.project?.id).toBe(PROJECTS.langy.id);
      expect(lister.calls).toContain(LANGWATCH.id);
    });
  });

  describe("given ACME's project listing fails", () => {
    const unlistedAcme = () =>
      multiOrgConfig({ organizations: [LANGWATCH, PERSONAL, { ...ACME, projects: undefined }] });

    /** @scenario "A project list that could not be loaded is never read as empty" */
    it("refuses a bare slug instead of reading ACME as empty", async () => {
      const cfg = unlistedAcme();

      const error = await refusal({
        cfg,
        project: "support-agent",
        scope: "project",
        listProjects: failingAcme(),
      });

      expect(error.code).toBe("project_index_unknown");
      expect(error.message).toContain("the projects in ACME could not be listed");
      expect(error.lines).toContain("  --project <org>/<project>");
      expect(cfg.organizations?.find((org) => org.id === ACME.id)?.projects).toBeUndefined();
    });

    it("refuses a slug found elsewhere, as ACME may hold it too", async () => {
      const error = await refusal({
        cfg: unlistedAcme(),
        project: "langy",
        scope: "project",
        listProjects: failingAcme(),
      });

      expect(error.code).toBe("project_index_unknown");
    });

    it("refuses to pick the only listed project on its own", async () => {
      const error = await refusal({
        cfg: multiOrgConfig({ organizations: [PERSONAL, { ...ACME, projects: undefined }] }),
        scope: "project",
        listProjects: failingAcme(),
      });

      expect(error.code).toBe("project_index_unknown");
    });

    it("still runs org/project in an organization that listed", async () => {
      const target = await resolveLoginTarget({
        cfg: unlistedAcme(),
        project: "langwatch/langy",
        scope: "project",
        listProjects: failingAcme(),
      });

      expect(target.project?.id).toBe(PROJECTS.langy.id);
    });

    it("still runs an exact project id", async () => {
      const target = await resolveLoginTarget({
        cfg: unlistedAcme(),
        project: PROJECTS.langy.id,
        scope: "project",
        listProjects: failingAcme(),
      });

      expect(target.project?.id).toBe(PROJECTS.langy.id);
    });
  });

  describe("when a cached slug gained a twin in another organization", () => {
    it("lists every organization once and refuses the now ambiguous slug", async () => {
      const lister = fixtureLister({
        [LANGWATCH.id]: LANGWATCH.projects!,
        [PERSONAL.id]: PERSONAL.projects!,
        [ACME.id]: [...ACME.projects!, { id: "proj_ac_langy", slug: "langy", name: "langy" }],
      });

      const error = await refusal({
        cfg: multiOrgConfig(),
        project: "langy",
        scope: "project",
        listProjects: lister,
      });

      expect(error.code).toBe("project_ambiguous");
      expect(error.message).toContain("langwatch/langy, acme/langy");
      expect([...lister.calls].toSorted()).toEqual([ACME.id, LANGWATCH.id, PERSONAL.id].toSorted());
    });

    it("refuses the slug when another organization cannot be listed again, even with a cached index", async () => {
      const error = await refusal({
        cfg: multiOrgConfig({ organizations: [LANGWATCH, PERSONAL, { ...ACME, projects: [] }] }),
        project: "langy",
        scope: "project",
        listProjects: failingAcme(),
      });

      expect(error.code).toBe("project_index_unknown");
    });

    it("answers an exact project id from the index without listing", async () => {
      const lister = fixtureLister();

      const target = await resolveLoginTarget({
        cfg: multiOrgConfig(),
        project: PROJECTS.langy.id,
        scope: "project",
        listProjects: lister,
      });

      expect(target.project?.id).toBe(PROJECTS.langy.id);
      expect(lister.calls).toEqual([]);
    });
  });

  describe("when a cached project's slug was renamed since", () => {
    /** @scenario "A slug renamed since the last listing no longer selects the project" */
    it("refuses the old slug instead of answering the renamed project", async () => {
      const error = await refusal({
        cfg: multiOrgConfig(),
        project: "langy",
        scope: "project",
        listProjects: fixtureLister({
          [LANGWATCH.id]: [{ ...PROJECTS.langy, slug: "langy-renamed" }],
          [PERSONAL.id]: PERSONAL.projects!,
          [ACME.id]: ACME.projects!,
        }),
      });

      expect(error.code).toBe("project_not_accessible");
    });
  });

  describe("given the default project's organization was removed", () => {
    it("runs --org in another organization without looking at the default", async () => {
      const target = await resolveLoginTarget({
        cfg: multiOrgConfig({
          organizations: [LANGWATCH, PERSONAL],
          removed_organizations: [{ id: ACME.id, name: "ACME", slug: "acme", reason: "revoked" }],
          default_project: { id: PROJECTS.supportAgent.id, organization_id: ACME.id },
        }),
        organization: "sam-personal",
        scope: "project",
        listProjects: fixtureLister(),
      });

      expect(target.organization.id).toBe(PERSONAL.id);
      expect(target.project?.id).toBe(PROJECTS.codingAgents.id);
    });
  });
});
