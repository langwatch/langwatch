/**
 * A multi-organization login through the credential resolver and the error renderer, and how the
 * exchange and each refresh are stored: one key per organization, removals kept with the reason.
 * Feature: specs/ai-gateway/governance/cli-login-organizations.feature
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("dotenv", () => ({ config: vi.fn(() => ({ parsed: {} })) }));

import { config } from "dotenv";

import {
  resetFallbackCredentialHolder,
  runWithCredentialHolder,
  scopedApiKey,
  scopedOrganization,
  scopedProjectId,
  setRequestedOrganization,
  setResolvedApiKey,
  setResolvedOrganization,
} from "../../../internal/credentialContext";
import { resolveCredentials } from "../apiKey";
import { renderErrorForHumans, setOutputFormat } from "../errorOutput";
import { stripAnsi } from "../formatting";
import { type GovernanceConfig, loadConfig, saveConfig } from "../governance/config";
import { mergeRefreshLogin, storeExchangeLogin } from "../governance/login-organizations";
import {
  ACME,
  KEYS,
  LANGWATCH,
  multiOrgConfig,
  PERSONAL,
  PROJECTS,
  useTempConfig,
} from "./multiOrgLoginFixture";

const mockedDotenv = vi.mocked(config);

const text = (spy: { mock: { calls: unknown[][] } }): string =>
  stripAnsi(spy.mock.calls.map((call) => call.map(String).join(" ")).join("\n"));

describe("a multi-organization login on this machine", () => {
  let temp: ReturnType<typeof useTempConfig>;
  let errorSpy: ReturnType<typeof vi.spyOn>;
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    temp = useTempConfig();
    for (const name of ["LANGWATCH_API_KEY", "LANGWATCH_ENDPOINT", "LANGWATCH_PROJECT_ID"]) {
      saved[name] = process.env[name];
      delete process.env[name];
    }
    mockedDotenv.mockReturnValue({ parsed: {} } as never);
    setOutputFormat("text");
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    resetFallbackCredentialHolder();
    temp.cleanup();
  });

  describe("when --org names an organization", () => {
    /** @scenario "--org runs an organization command in that organization" */
    it("sends the login's key for that organization and says where it runs", async () => {
      saveConfig(multiOrgConfig());

      await runWithCredentialHolder(async () => {
        setRequestedOrganization("sam-personal");
        await resolveCredentials();

        expect(scopedApiKey()).toBe(KEYS.personal);
        expect(scopedOrganization()?.id).toBe(PERSONAL.id);
        expect(scopedProjectId()).toBe(PROJECTS.codingAgents.id);
      });
      expect(text(errorSpy)).toContain("Sam Rivera Personal / coding-agents");
    });
  });

  describe("given a login made before this change for LangWatch only", () => {
    /** @scenario "A login from before this change keeps its personal project as the default" */
    it("runs a project command in the personal project with the one key", async () => {
      saveConfig({
        gateway_url: "https://gateway.langwatch.ai",
        control_plane_url: "https://app.langwatch.ai",
        access_token: "lw_at_test",
        refresh_token: "lw_rt_test",
        organization: { id: LANGWATCH.id, slug: "langwatch", name: "LangWatch" },
        cli_api_key: KEYS.langwatch,
        personal_project: {
          id: PROJECTS.langwatchSam.id,
          slug: "sam",
          name: "sam",
          validated_at: Math.floor(Date.now() / 1000),
        },
      });

      await runWithCredentialHolder(async () => {
        const resolved = await resolveCredentials();

        expect(resolved.projectId).toBe(PROJECTS.langwatchSam.id);
        expect(scopedApiKey()).toBe(KEYS.langwatch);
        expect(scopedOrganization()).toBeUndefined();
      });
    });
  });

  describe("given LANGWATCH_API_KEY in .env is a project key for acme/support-agent", () => {
    /** @scenario "A key in the environment answers before the login" */
    it("runs with that key and says on stderr it came from LANGWATCH_API_KEY, not the login", async () => {
      saveConfig(multiOrgConfig());
      const envKey = "sk-lw-acmesupportagentprojectkey";
      mockedDotenv.mockReturnValue({ parsed: { LANGWATCH_API_KEY: envKey } } as never);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(JSON.stringify({ name: "ACME / support-agent" }))),
      );

      await runWithCredentialHolder(async () => {
        const resolved = await resolveCredentials();

        expect(resolved.source).toBe("env");
        expect(scopedApiKey()).toBe(envKey);
      });
      expect(text(errorSpy)).toContain(
        "Using LANGWATCH_API_KEY from .env (ACME / support-agent), not your login.",
      );
    });
  });

  describe("when a command is refused by his live role", () => {
    /** @scenario "A lower role applies on the next request" */
    it("names his role, says to ask a LangWatch admin, and never says log in again", () => {
      const lowered = { ...LANGWATCH, role: "EXTERNAL" };
      saveConfig(multiOrgConfig({ organizations: [lowered, PERSONAL, ACME] }));

      const rendered = runWithCredentialHolder(() => {
        setResolvedApiKey(KEYS.langwatch);
        setResolvedOrganization({ id: LANGWATCH.id, name: "LangWatch", slug: "langwatch" });
        return renderErrorForHumans({
          code: "api_key_permission_denied",
          kind: "api_key_permission_denied",
          message: "This API key does not have permission evaluations:manage",
          httpStatus: 403,
          meta: { permission: "evaluations:manage" },
          isHandled: true,
          retryable: false,
        });
      });

      expect(rendered).toContain(
        "Error: your role in LangWatch can't do this (evaluations:manage).",
      );
      expect(rendered).toContain("Your role there is Lite Member.");
      expect(rendered).toContain("Ask a LangWatch admin.");
      expect(rendered).not.toMatch(/langwatch login|log in again/i);
    });
  });

  describe("when an organization's key is refused and the login already knows it lost it", () => {
    it("says why instead of the generic advice", () => {
      saveConfig(
        multiOrgConfig({
          removed_organizations: [{ id: ACME.id, name: "ACME", slug: "acme", reason: "revoked" }],
        }),
      );

      const rendered = runWithCredentialHolder(() => {
        setResolvedApiKey(KEYS.acme);
        setResolvedOrganization({ id: ACME.id, name: "ACME", slug: "acme" });
        return renderErrorForHumans({
          code: "unauthorized",
          kind: "unauthorized",
          message: "Invalid API key",
          httpStatus: 401,
          meta: {},
          isHandled: true,
          retryable: false,
        });
      });

      expect(rendered).toContain("Error: an ACME admin removed this login's access to ACME.");
    });
  });
});

describe("storing the login", () => {
  const exchangeLogin = {
    reach: { kind: "all" as const },
    default_organization_id: LANGWATCH.id,
    organizations: [
      {
        id: LANGWATCH.id,
        name: "LangWatch",
        slug: "langwatch",
        role: "ADMIN",
        cli_api_key: KEYS.langwatch,
        cli_api_key_scope: { kind: "organization" as const, project_ids: [] },
        personal_project: { id: PROJECTS.langwatchSam.id, slug: "sam", name: "sam" },
      },
      {
        id: ACME.id,
        name: "ACME",
        slug: "acme",
        role: "MEMBER",
        cli_api_key: KEYS.acme,
        cli_api_key_scope: { kind: "organization" as const, project_ids: [] },
      },
    ],
    removed: [],
  };

  const freshCfg = (): GovernanceConfig => ({
    gateway_url: "g",
    control_plane_url: "c",
    user: { id: "user_sam" },
    organization: { id: LANGWATCH.id },
    cli_api_key: KEYS.langwatch,
  });

  it("keeps one key per organization and mirrors the home organization", () => {
    const cfg = freshCfg();

    storeExchangeLogin({
      cfg,
      login: exchangeLogin,
      previousUserId: "user_sam",
      device: "box",
    });

    expect(cfg.organizations?.map((org) => [org.id, org.cli_api_key])).toEqual([
      [LANGWATCH.id, KEYS.langwatch],
      [ACME.id, KEYS.acme],
    ]);
    expect(cfg.cli_api_key).toBe(KEYS.langwatch);
    expect(cfg.login_device).toBe("box");
  });

  it("treats an exchange without a login as a one-organization login", () => {
    const cfg = { ...multiOrgConfig(), default_project: { id: "p", organization_id: "o" } };

    storeExchangeLogin({ cfg, login: undefined, previousUserId: "user_sam" });

    expect(cfg.organizations).toBeUndefined();
    expect(cfg.default_project).toBeUndefined();
  });

  it("drops the previous person's default", () => {
    const cfg = {
      ...freshCfg(),
      default_project: { id: PROJECTS.supportAgent.id, organization_id: ACME.id },
    };

    storeExchangeLogin({ cfg, login: exchangeLogin, previousUserId: "someone_else" });

    expect(cfg.default_project).toBeUndefined();
  });

  it("keeps stored keys at a refresh, adds new ones and moves lost organizations to removed", () => {
    const cfg = freshCfg();
    storeExchangeLogin({ cfg, login: exchangeLogin, previousUserId: "user_sam" });

    mergeRefreshLogin({
      cfg,
      login: {
        default_organization_id: LANGWATCH.id,
        organizations: [
          { id: LANGWATCH.id, name: "LangWatch", slug: "langwatch", role: "EXTERNAL" },
          {
            id: "org_globex",
            name: "Globex",
            slug: "globex",
            role: "MEMBER",
            cli_api_key: "sk-lw-glLookup01_globexsecret",
            cli_api_key_scope: { kind: "organization", project_ids: [] },
          },
        ],
        removed: [{ id: ACME.id, name: "ACME", slug: "acme", reason: "offboarded" }],
      },
    });

    expect(cfg.organizations?.map((org) => [org.id, org.cli_api_key, org.role])).toEqual([
      [LANGWATCH.id, KEYS.langwatch, "EXTERNAL"],
      ["org_globex", "sk-lw-glLookup01_globexsecret", "MEMBER"],
    ]);
    expect(cfg.removed_organizations).toEqual([
      { id: ACME.id, name: "ACME", slug: "acme", reason: "offboarded" },
    ]);
  });

  it("moves the legacy fields to the new home when the home organization is lost", () => {
    const cfg = freshCfg();
    storeExchangeLogin({ cfg, login: exchangeLogin, previousUserId: "user_sam" });

    mergeRefreshLogin({
      cfg,
      login: {
        default_organization_id: ACME.id,
        organizations: [{ id: ACME.id, name: "ACME", slug: "acme" }],
        removed: [{ id: LANGWATCH.id, reason: "revoked" }],
      },
    });

    expect(cfg.organization?.id).toBe(ACME.id);
    expect(cfg.cli_api_key).toBe(KEYS.acme);
    expect(cfg.personal_project).toBeUndefined();
  });

  /** @scenario "The home organization's AI tool keys end with it" */
  it("drops the old home's AI tool keys and policies when the home organization changes", () => {
    const cfg = freshCfg();
    storeExchangeLogin({ cfg, login: exchangeLogin, previousUserId: "user_sam" });
    cfg.default_personal_vk = { id: "vk", secret: "vk-lw-old", prefix: "vk-lw" };
    cfg.default_personal_ingest_keys = { claude_code: { id: "ik", secret: "ik-lw-old" } };
    cfg.tool_policies = {};

    mergeRefreshLogin({
      cfg,
      login: {
        default_organization_id: ACME.id,
        organizations: [{ id: ACME.id, name: "ACME", slug: "acme" }],
        removed: [{ id: LANGWATCH.id, reason: "revoked" }],
      },
    });

    expect(cfg.default_personal_vk).toBeUndefined();
    expect(cfg.default_personal_ingest_keys).toBeUndefined();
    expect(cfg.tool_policies).toBeUndefined();
  });

  it("survives a round trip through the config file", () => {
    const temp = useTempConfig();
    try {
      const cfg = freshCfg();
      storeExchangeLogin({ cfg, login: exchangeLogin, previousUserId: "user_sam" });
      saveConfig(cfg);

      expect(loadConfig().organizations?.map((org) => org.slug)).toEqual(["langwatch", "acme"]);
    } finally {
      temp.cleanup();
    }
  });
});
