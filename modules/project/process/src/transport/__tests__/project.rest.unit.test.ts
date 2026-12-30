/**
 * @vitest-environment node
 * The `/api/projects` REST door: input validation, route access, the status
 * a domain refusal becomes, and the wire body — not what the domain decides.
 * Spec: specs/projects/projects-management-door.feature
 */
import {
  type DataPrivacyPiiRedactionLevel,
  PiiFinancingAcceptanceRequiredError,
} from "@langwatch/data-privacy-contract";
import {
  DestinationTeamNotFoundError,
  PersonalProjectProtectedError,
  PersonalWorkspaceBoundaryError,
  ProjectNotFoundError,
  type ArchivedProject,
  type Project,
  type ProjectWithTeam,
} from "@langwatch/project-contract";
import { describe, expect, it, vi } from "vitest";

import { API_KEY_ID, mountProjectRest, ORGANIZATION_ID } from "./project.rest.harness.ts";

const NOW = new Date("2026-08-24T00:00:00.000Z");

function project(overrides: Partial<Project> = {}): Project {
  return {
    id: "project_1",
    name: "My Test Project",
    slug: "my-test-project",
    apiKey: "sk-lw-base-key-of-the-project",
    lwqlKey: "lwql-key",
    teamId: "team-1",
    language: "python",
    framework: "langchain",
    kind: "application",
    firstMessage: false,
    integrated: false,
    createdAt: NOW,
    updatedAt: NOW,
    userLinkTemplate: null,
    traceSharingEnabled: false,
    presenceEnabled: false,
    s3Endpoint: null,
    s3AccessKeyId: null,
    s3SecretAccessKey: null,
    s3Bucket: null,
    archivedAt: null,
    isPersonal: false,
    ownerUserId: null,
    personalFeatures: null,
    departmentId: null,
    langyEgressAllowlist: null,
    lastCodingAgentSessionAt: null,
    lastCodingAgentPullRequestAt: null,
    ...overrides,
  };
}

function projectWithTeam(overrides: Partial<ProjectWithTeam> = {}): ProjectWithTeam {
  return {
    ...project(),
    team: {
      id: "team-1",
      name: "Team",
      slug: "team",
      organizationId: ORGANIZATION_ID,
      createdAt: NOW,
      updatedAt: NOW,
      archivedAt: null,
      isPersonal: false,
      ownerUserId: null,
      departmentId: null,
    },
    ...overrides,
  };
}

describe("the projects REST family", () => {
  describe("given no credential", () => {
    it("refuses before the request reaches the application", async () => {
      const findWithTeam = vi.fn(async () => projectWithTeam());
      const { hono } = mountProjectRest({ app: { findWithTeam } });

      const response = await hono.request("/api/projects/project_1");

      expect(response.status).toBe(401);
      expect(findWithTeam).not.toHaveBeenCalled();
    });

    it("refuses a credential it does not recognise", async () => {
      const { send } = mountProjectRest();

      const response = await send("/api/projects/project_1", {
        credential: "sk-lw-invalid_token",
      });

      expect(response.status).toBe(401);
    });
  });

  describe("when the caller uses the /api/v1 path", () => {
    it.each(["/api/projects/project_1", "/api/v1/projects/project_1"])(
      "answers %s the same",
      async (path) => {
        const findWithTeam = vi.fn(async () => projectWithTeam());
        const { send } = mountProjectRest({ app: { findWithTeam } });

        const response = await send(path);

        expect(response.status).toBe(200);
        expect(findWithTeam).toHaveBeenCalledTimes(1);
      },
    );
  });

  describe("when one project is read", () => {
    /** @scenario Reading a project never discloses its base key */
    it("answers without the base key or the service key", async () => {
      const { send } = mountProjectRest({
        app: { findWithTeam: vi.fn(async () => projectWithTeam()) },
      });

      const response = await send("/api/projects/project_1");

      expect(response.status).toBe(200);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body.id).toBe("project_1");
      expect(body).not.toHaveProperty("apiKey");
      expect(body).not.toHaveProperty("serviceApiKey");
      expect(JSON.stringify(body)).not.toContain(project().apiKey);
    });

    /** @scenario "Reading a project answers its PII redaction level" */
    it("answers the project's PII redaction level", async () => {
      const getPiiRedactionLevel = vi.fn(
        async (): Promise<DataPrivacyPiiRedactionLevel> => "DISABLED",
      );
      const { send } = mountProjectRest({
        app: { findWithTeam: vi.fn(async () => projectWithTeam()), getPiiRedactionLevel },
      });

      const response = await send("/api/projects/project_1");

      await expect(response.json()).resolves.toMatchObject({ piiRedactionLevel: "DISABLED" });
      expect(getPiiRedactionLevel).toHaveBeenCalledWith({ projectId: "project_1" });
    });

    it("reports an unknown id as not found", async () => {
      const { send } = mountProjectRest({
        app: { findWithTeam: vi.fn(async () => null) },
      });

      expect((await send("/api/projects/project_doesnotexist")).status).toBe(404);
    });

    /** @scenario A project in another organization is not disclosed */
    it("reports a project in another organization as not found, disclosing nothing", async () => {
      const foreign = projectWithTeam({
        team: { ...projectWithTeam().team, organizationId: "organization-other" },
      });
      const { send } = mountProjectRest({
        app: { findWithTeam: vi.fn(async () => foreign) },
      });

      const response = await send("/api/projects/project_1");

      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain(foreign.apiKey);
    });
  });

  describe("when a project is updated", () => {
    /** @scenario PATCH /api/projects/:id updates project name */
    it("sends exactly the fields the body carried and answers with the result", async () => {
      const updateInOrganization = vi.fn(async () =>
        project({ name: "Updated Project Name", language: "typescript" }),
      );
      const { send } = mountProjectRest({ app: { updateInOrganization } });

      const response = await send("/api/projects/project_1", {
        method: "PATCH",
        body: { name: "Updated Project Name", language: "typescript" },
      });

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        name: "Updated Project Name",
        language: "typescript",
        framework: "langchain",
      });
      expect(updateInOrganization).toHaveBeenCalledWith({
        projectId: "project_1",
        organizationId: ORGANIZATION_ID,
        data: { name: "Updated Project Name", language: "typescript" },
        by: { type: "apiKey", id: API_KEY_ID },
      });
    });

    /**
     * @scenario "the management door writes at the organization the credential resolved"
     *
     * The organization is the CREDENTIAL's, never the project's own. It is the
     * one argument that keeps a token issued for one organization from writing
     * to another's project, and the operation the door calls is named for it.
     */
    it("scopes the write to the credential's organization and nothing else", async () => {
      const updateInOrganization = vi.fn(async () => project());
      const { send } = mountProjectRest({ app: { updateInOrganization } });

      await send("/api/projects/project_1", { method: "PATCH", body: { name: "Renamed" } });

      expect(updateInOrganization).toHaveBeenCalledWith(
        expect.objectContaining({ organizationId: ORGANIZATION_ID }),
      );
    });

    /** @scenario PATCH /api/projects/:id moves project to different team */
    it("moves the project when the body names a destination team", async () => {
      const updateInOrganization = vi.fn(async () => project({ teamId: "team-destination" }));
      const { send } = mountProjectRest({ app: { updateInOrganization } });

      const response = await send("/api/projects/project_1", {
        method: "PATCH",
        body: { teamId: "team-destination" },
      });

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({ teamId: "team-destination" });
      expect(updateInOrganization).toHaveBeenCalledWith(
        expect.objectContaining({ data: { teamId: "team-destination" } }),
      );
    });

    /** @scenario PATCH /api/projects/:id updates name and team together */
    it("sends a rename and a move as one write", async () => {
      const updateInOrganization = vi.fn(async () =>
        project({ name: "Moved And Renamed", teamId: "team-destination" }),
      );
      const { send } = mountProjectRest({ app: { updateInOrganization } });

      await send("/api/projects/project_1", {
        method: "PATCH",
        body: { name: "Moved And Renamed", teamId: "team-destination" },
      });

      expect(updateInOrganization).toHaveBeenCalledOnce();
      expect(updateInOrganization).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { name: "Moved And Renamed", teamId: "team-destination" },
        }),
      );
    });

    /**
     * @scenario PATCH rejects non-existent teamId
     * @scenario PATCH rejects teamId of archived team
     * @scenario PATCH rejects teamId from different organization
     *
     * All three are one refusal at this boundary: the application decides which
     * destination teams are reachable and says so with one error, and the door
     * turns that into 400. Which destinations qualify is the service's test.
     */
    it("reads an unreachable destination team as a bad request", async () => {
      const { send } = mountProjectRest({
        app: {
          updateInOrganization: vi.fn(async (): Promise<Project> => {
            throw new DestinationTeamNotFoundError("Destination team not found");
          }),
        },
      });

      const response = await send("/api/projects/project_1", {
        method: "PATCH",
        body: { teamId: "nonexistent-team" },
      });

      expect(response.status).toBe(400);
    });

    /**
     * @scenario PATCH with teamId and name is atomic
     *
     * The door's half of atomicity is that the rename and the move travel in
     * ONE update call, so a rejected destination cannot leave a persisted
     * rename behind. Whether that call is transactional is the repository's.
     */
    it("does not write the name separately when the move is refused", async () => {
      const updateInOrganization = vi.fn(async (): Promise<Project> => {
        throw new DestinationTeamNotFoundError("Destination team not found");
      });
      const { send } = mountProjectRest({ app: { updateInOrganization } });

      const response = await send("/api/projects/project_1", {
        method: "PATCH",
        body: { name: "Should Not Persist", teamId: "nonexistent-team" },
      });

      expect(response.status).toBe(400);
      expect(updateInOrganization).toHaveBeenCalledOnce();
      expect(updateInOrganization).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { name: "Should Not Persist", teamId: "nonexistent-team" },
        }),
      );
    });

    it("reports an unknown project as not found", async () => {
      const { send } = mountProjectRest({
        app: {
          updateInOrganization: vi.fn(async (): Promise<Project> => {
            throw new ProjectNotFoundError();
          }),
        },
      });

      const response = await send("/api/projects/project_ghost", {
        method: "PATCH",
        body: { name: "Whatever" },
      });

      expect(response.status).toBe(404);
    });

    /** @scenario "Updating a project's PII redaction level writes it through data privacy" */
    it("writes the level after the project fields and answers the level read back", async () => {
      const updateInOrganization = vi.fn(async () => project({ name: "Renamed" }));
      const setPiiRedactionLevel = vi.fn(async () => undefined);
      const { send } = mountProjectRest({
        app: {
          updateInOrganization,
          setPiiRedactionLevel,
          getPiiRedactionLevel: vi.fn(async (): Promise<DataPrivacyPiiRedactionLevel> => "STRICT"),
        },
      });

      const response = await send("/api/projects/project_1", {
        method: "PATCH",
        body: { name: "Renamed", piiRedactionLevel: "STRICT" },
      });

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        name: "Renamed",
        piiRedactionLevel: "STRICT",
      });
      expect(updateInOrganization).toHaveBeenCalledWith(
        expect.objectContaining({ data: { name: "Renamed" } }),
      );
      expect(setPiiRedactionLevel).toHaveBeenCalledWith({
        projectId: "project_1",
        level: "STRICT",
      });
    });

    /** @scenario "A PII redaction level that is refused leaves the whole project as it was" */
    it("writes neither the name nor a level data privacy refuses", async () => {
      const updateInOrganization = vi.fn(async () => project());
      const setPiiRedactionLevel = vi.fn(async () => undefined);
      const { send } = mountProjectRest({
        app: {
          findWithTeam: vi.fn(async () => projectWithTeam()),
          assertPiiRedactionLevelSettable: vi.fn(async () => {
            throw new PiiFinancingAcceptanceRequiredError();
          }),
          updateInOrganization,
          setPiiRedactionLevel,
        },
      });

      const response = await send("/api/projects/project_1", {
        method: "PATCH",
        body: { name: "Renamed", piiRedactionLevel: "STRICT" },
      });

      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        code: "pii_financing_acceptance_required",
      });
      expect(updateInOrganization).not.toHaveBeenCalled();
      expect(setPiiRedactionLevel).not.toHaveBeenCalled();
    });

    /** @scenario "A PATCH without a PII redaction level leaves it alone" */
    it("writes no level when the body carries none", async () => {
      const setPiiRedactionLevel = vi.fn(async () => undefined);
      const { send } = mountProjectRest({
        app: { updateInOrganization: vi.fn(async () => project()), setPiiRedactionLevel },
      });

      const response = await send("/api/projects/project_1", {
        method: "PATCH",
        body: { name: "Renamed" },
      });

      expect(response.status).toBe(200);
      expect(setPiiRedactionLevel).not.toHaveBeenCalled();
    });

    /** @scenario "An unknown PII redaction level is refused before anything is written" */
    it("refuses a level outside STRICT, ESSENTIAL and DISABLED", async () => {
      const updateInOrganization = vi.fn(async () => project());
      const setPiiRedactionLevel = vi.fn(async () => undefined);
      const { send } = mountProjectRest({ app: { updateInOrganization, setPiiRedactionLevel } });

      const response = await send("/api/projects/project_1", {
        method: "PATCH",
        body: { piiRedactionLevel: "custom" },
      });

      expect(response.status).toBe(422);
      expect(updateInOrganization).not.toHaveBeenCalled();
      expect(setPiiRedactionLevel).not.toHaveBeenCalled();
    });

    /** @scenario "A PII redaction level for a project outside the organization is never written" */
    it("writes no level when the project is not in the organization", async () => {
      const setPiiRedactionLevel = vi.fn(async () => undefined);
      const { send } = mountProjectRest({
        app: {
          updateInOrganization: vi.fn(async (): Promise<Project> => {
            throw new ProjectNotFoundError();
          }),
          setPiiRedactionLevel,
        },
      });

      const response = await send("/api/projects/project_other", {
        method: "PATCH",
        body: { piiRedactionLevel: "DISABLED" },
      });

      expect(response.status).toBe(404);
      expect(setPiiRedactionLevel).not.toHaveBeenCalled();
    });

    it("reads a personal-workspace boundary as a refusal", async () => {
      const { send } = mountProjectRest({
        app: {
          updateInOrganization: vi.fn(async (): Promise<Project> => {
            throw new PersonalWorkspaceBoundaryError("Not managed here");
          }),
        },
      });

      const response = await send("/api/projects/project_1", {
        method: "PATCH",
        body: { name: "Whatever" },
      });

      expect(response.status).toBe(403);
    });
  });

  describe("when a project is archived", () => {
    it("answers with the archived project's id, name and timestamp", async () => {
      const archivedAt = new Date("2026-08-25T00:00:00.000Z");
      const archiveInOrganization = vi.fn(async () => ({ ...project(), archivedAt }));
      const { send } = mountProjectRest({ app: { archiveInOrganization } });

      const response = await send("/api/projects/project_1", { method: "DELETE" });

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        id: "project_1",
        name: "My Test Project",
        archivedAt: archivedAt.toISOString(),
      });
      expect(archiveInOrganization).toHaveBeenCalledWith({
        projectId: "project_1",
        organizationId: ORGANIZATION_ID,
      });
    });

    it("reports an unknown project as not found", async () => {
      const { send } = mountProjectRest({
        app: {
          archiveInOrganization: vi.fn(async (): Promise<ArchivedProject> => {
            throw new ProjectNotFoundError();
          }),
        },
      });

      expect((await send("/api/projects/project_nope", { method: "DELETE" })).status).toBe(404);
    });

    it("refuses to archive a personal project", async () => {
      const { send } = mountProjectRest({
        app: {
          archiveInOrganization: vi.fn(async (): Promise<ArchivedProject> => {
            throw new PersonalProjectProtectedError("Personal projects cannot be archived");
          }),
        },
      });

      expect((await send("/api/projects/project_1", { method: "DELETE" })).status).toBe(403);
    });
  });

  /**
   * `/api/projects` reached with an ORGANIZATION API token: the base key
   * authenticates every ingestion call, so both routes are withdrawn
   * outright (`refuseBaseKeyToApiToken`) — {@link ProjectManagementApi} carries none.
   */
  describe("given a caller holding an organization API token", () => {
    /**
     * @scenario "An API key principal cannot read the base key"
     * @scenario "The REST project-key routes stay refused"
     */
    it("refuses the base key however much the token holds on that project", async () => {
      const findWithTeam = vi.fn(async () => projectWithTeam());
      const { send } = mountProjectRest({
        app: { findWithTeam },
        grantedOnProject: { project_1: ["project:view", "project:update", "project:manage"] },
      });

      const response = await send("/api/projects/project_1/api-key");

      expect(response.status).toBe(403);
      expect(await response.text()).not.toContain(project().apiKey);
    });

    /** @scenario "API key refusal happens before the project is read" */
    it("refuses an unknown project id the same way, without looking it up", async () => {
      const findWithTeam = vi.fn(async () => null);
      const { send } = mountProjectRest({
        app: { findWithTeam },
        grantedOnProject: { project_doesnotexist: ["project:manage"] },
      });

      const response = await send("/api/projects/project_doesnotexist/api-key");

      // 403 and not 404: a 404 here would answer "does this project exist?"
      // for any token that can reach the door.
      expect(response.status).toBe(403);
      expect(findWithTeam).not.toHaveBeenCalled();
    });

    it("names the one way the key can still be read", async () => {
      const { send } = mountProjectRest({
        app: { findWithTeam: vi.fn(async () => projectWithTeam()) },
        grantedOnProject: { project_1: ["project:manage"] },
      });

      expect(await (await send("/api/projects/project_1/api-key")).text()).toContain(
        "signed-in project administrator",
      );
    });
  });

  describe("when an organization API token asks for the base key to be rotated", () => {
    /** @scenario "The REST project-key routes stay refused" */
    it("refuses, and hands back nothing that could authenticate", async () => {
      const { send } = mountProjectRest({
        app: { findWithTeam: vi.fn(async () => projectWithTeam()) },
        grantedOnProject: { project_1: ["project:manage"] },
      });

      const response = await send("/api/projects/project_1/regenerate-api-key", {
        method: "POST",
      });

      expect(response.status).toBe(403);
      expect(await response.text()).not.toContain("sk-lw");
    });
  });

  /**
   * Finding H4 of the 2026-09-04 feature-surface security pass.
   * Spec: specs/security/resource-scope-permission-checks.feature
   */
  describe("given a credential whose grant covers one project and not its sibling", () => {
    // Organization-wide grants stay held, so a check resolved at the
    // organization would pass every route below: what refuses the sibling is
    // the project scope, and nothing else.
    const SCOPED = {
      granted: ["project:view", "project:update", "project:delete", "project:manage"],
      grantedOnProject: {
        project_1: ["project:view", "project:update", "project:delete", "project:manage"],
        project_2: [],
      },
    };

    /** @scenario A project route resolves its permission at the project it names */
    it("refuses to read a sibling project, and never reaches the application", async () => {
      const findWithTeam = vi.fn(async () => projectWithTeam());
      const { send } = mountProjectRest({ ...SCOPED, app: { findWithTeam } });

      expect((await send("/api/projects/project_2")).status).toBe(403);
      expect(findWithTeam).not.toHaveBeenCalled();
    });

    it("refuses to update or archive a sibling project", async () => {
      const updateInOrganization = vi.fn(async () => project());
      const archiveInOrganization = vi.fn(async () => ({ ...project(), archivedAt: new Date(0) }));
      const { send } = mountProjectRest({
        ...SCOPED,
        app: { updateInOrganization, archiveInOrganization },
      });

      expect(
        (await send("/api/projects/project_2", { method: "PATCH", body: { name: "Renamed" } }))
          .status,
      ).toBe(403);
      expect((await send("/api/projects/project_2", { method: "DELETE" })).status).toBe(403);
      expect(updateInOrganization).not.toHaveBeenCalled();
      expect(archiveInOrganization).not.toHaveBeenCalled();
    });

    /**
     * Still refused, and now for a stronger reason than scope: this door
     * refuses base-key rotation to EVERY organization token, sibling or not.
     * The scenario asks only that a sibling's key is not rotated, so it is
     * satisfied either way.
     */
    /** @scenario Rotating a project's ingestion key is authorized on that project */
    it("refuses to rotate a sibling project's ingestion key, and rotates nothing", async () => {
      const { send } = mountProjectRest({
        ...SCOPED,
        app: { findWithTeam: vi.fn(async () => projectWithTeam()) },
      });

      const response = await send("/api/projects/project_2/regenerate-api-key", {
        method: "POST",
      });

      expect(response.status).toBe(403);
      expect(await response.text()).not.toContain("sk-lw");
    });

    it("still serves the project the grant does name", async () => {
      const { send } = mountProjectRest({
        ...SCOPED,
        app: { findWithTeam: vi.fn(async () => projectWithTeam()) },
      });

      expect((await send("/api/projects/project_1")).status).toBe(200);
    });
  });
});
