import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

import {
  configPath,
  defaultConfigPath,
  displayConfigPath,
  isIsolatedConfig,
  loadConfig,
  saveConfig,
  clearConfig,
  isLoggedIn,
  isCanonicalVkSecret,
  configWriteProblem,
} from "../config";

const tmpFile = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lw-cfg-"));
  return path.join(dir, "config.json");
};

describe("governance config persistence", () => {
  let prev: string | undefined;
  let p: string;

  beforeEach(() => {
    prev = process.env.LANGWATCH_CLI_CONFIG;
    p = tmpFile();
    process.env.LANGWATCH_CLI_CONFIG = p;
  });
  afterEach(() => {
    if (prev === undefined) delete process.env.LANGWATCH_CLI_CONFIG;
    else process.env.LANGWATCH_CLI_CONFIG = prev;
  });

  it("returns defaults when no file exists", () => {
    expect(fs.existsSync(p)).toBe(false);
    const cfg = loadConfig();
    expect(cfg.gateway_url).toMatch(/^https?:\/\//);
    expect(cfg.control_plane_url).toMatch(/^https?:\/\//);
    expect(isLoggedIn(cfg)).toBe(false);
  });

  describe("when inferring the self-hosted gateway URL", () => {
    let prevEndpoint: string | undefined;
    let prevGateway: string | undefined;
    beforeEach(() => {
      prevEndpoint = process.env.LANGWATCH_ENDPOINT;
      prevGateway = process.env.LANGWATCH_GATEWAY_URL;
      delete process.env.LANGWATCH_GATEWAY_URL;
    });
    afterEach(() => {
      if (prevEndpoint === undefined) delete process.env.LANGWATCH_ENDPOINT;
      else process.env.LANGWATCH_ENDPOINT = prevEndpoint;
      if (prevGateway === undefined) delete process.env.LANGWATCH_GATEWAY_URL;
      else process.env.LANGWATCH_GATEWAY_URL = prevGateway;
    });

    it("defaults gateway to localhost:5563 when LANGWATCH_ENDPOINT is localhost", () => {
      process.env.LANGWATCH_ENDPOINT = "http://localhost:5560";
      const cfg = loadConfig();
      expect(cfg.gateway_url).toBe("http://localhost:5563");
    });

    it("defaults gateway to localhost:5563 when LANGWATCH_ENDPOINT is 127.0.0.1", () => {
      process.env.LANGWATCH_ENDPOINT = "http://127.0.0.1:5560";
      const cfg = loadConfig();
      expect(cfg.gateway_url).toBe("http://localhost:5563");
    });

    it("defaults gateway to production when LANGWATCH_ENDPOINT is unset", () => {
      delete process.env.LANGWATCH_ENDPOINT;
      const cfg = loadConfig();
      expect(cfg.gateway_url).toBe("https://gateway.langwatch.ai");
    });

    it("explicit LANGWATCH_GATEWAY_URL always wins regardless of endpoint", () => {
      process.env.LANGWATCH_ENDPOINT = "http://localhost:5560";
      process.env.LANGWATCH_GATEWAY_URL = "https://custom.example/v1";
      const cfg = loadConfig();
      expect(cfg.gateway_url).toBe("https://custom.example/v1");
    });
  });

  it("save → load roundtrip preserves all fields, file is mode 0600", () => {
    const original = {
      gateway_url: "http://gw.example",
      control_plane_url: "http://app.example",
      access_token: "at_x",
      refresh_token: "rt_x",
      expires_at: 1700000000,
      user: { id: "u_1", email: "j@x.com", name: "Jane" },
      organization: { id: "o_1", slug: "miro", name: "Miro" },
      default_personal_vk: {
        id: "vk_1",
        secret: "vk-lw-01HZX9N4TESTULIDTESTULID00",
        prefix: "vk-lw-01HZX9N",
      },
      tool_mode: { claude: "ingestion" as const },
      default_personal_ingest_keys: {
        codex: { secret: "ik-lw-cache00000000000_secret" },
      },
      tool_project_keys: {
        codex: {
          secret: "ik-lw-pin0000000000000_secret",
          project_id: "proj_1",
          project_slug: "acme-app",
          endpoint: "https://lw.acme.dev",
        },
      },
    };
    saveConfig(original);

    const stat = fs.statSync(p);
    expect(stat.mode & 0o777).toBe(0o600);

    const loaded = loadConfig();
    expect(loaded).toEqual(expect.objectContaining(original));
    expect(isLoggedIn(loaded)).toBe(true);
  });

  describe("when a hand-edited project pin carries no secret", () => {
    it("drops that entry and keeps the pins that do", () => {
      fs.writeFileSync(
        p,
        JSON.stringify({
          gateway_url: "http://gw.example",
          control_plane_url: "http://app.example",
          access_token: "at_x",
          tool_project_keys: {
            codex: { project_slug: "acme-app" },
            claude: { secret: "ik-lw-pin0000000000000_secret" },
          },
        }),
      );

      const loaded = loadConfig();

      // Kept, the codex entry would hand `Bearer undefined` to every reader
      // that trusts the declared type.
      expect(loaded.tool_project_keys?.codex).toBeUndefined();
      expect(loaded.tool_project_keys?.claude?.secret).toBe("ik-lw-pin0000000000000_secret");
    });
  });

  describe("when a stored personal VK secret is in a legacy format", () => {
    it("drops the stale default_personal_vk block on load", () => {
      // Legacy `lw_vk_live_` secrets predate the canonical `vk-lw-` format
      // and route every gateway call to a malformed_key 401. loadConfig
      // must drop them so the wrapper preflight prompts a fresh login.
      fs.writeFileSync(
        p,
        JSON.stringify({
          gateway_url: "http://gw.example",
          control_plane_url: "http://app.example",
          access_token: "at_x",
          default_personal_vk: {
            id: "vk_legacy",
            secret: "lw_vk_live_01KQX0YJTSTALELEGACYSECRET",
            prefix: "lw_vk_live_",
          },
        }),
      );
      const loaded = loadConfig();
      expect(loaded.default_personal_vk).toBeUndefined();
      // Session itself is untouched — only the poisoned VK is dropped.
      expect(loaded.access_token).toBe("at_x");
    });

    it("keeps a canonical vk-lw- secret intact", () => {
      fs.writeFileSync(
        p,
        JSON.stringify({
          gateway_url: "http://gw.example",
          control_plane_url: "http://app.example",
          default_personal_vk: {
            id: "vk_ok",
            secret: "vk-lw-01HZX9N4TESTULIDTESTULID00",
            prefix: "vk-lw-01HZX9N",
          },
        }),
      );
      const loaded = loadConfig();
      expect(loaded.default_personal_vk?.secret).toBe("vk-lw-01HZX9N4TESTULIDTESTULID00");
    });
  });

  describe("isCanonicalVkSecret()", () => {
    it("accepts vk-lw- prefixed secrets", () => {
      expect(isCanonicalVkSecret("vk-lw-01HZX9N4ABCDEF")).toBe(true);
    });
    it("rejects legacy lw_vk_live_ secrets", () => {
      expect(isCanonicalVkSecret("lw_vk_live_01KQX0YJ")).toBe(false);
    });
    it("rejects undefined / empty", () => {
      expect(isCanonicalVkSecret(undefined)).toBe(false);
      expect(isCanonicalVkSecret("")).toBe(false);
    });
  });

  describe("when loading a user-scoped login key", () => {
    const write = (extra: Record<string, unknown>): void => {
      fs.writeFileSync(
        p,
        JSON.stringify({
          gateway_url: "https://gateway.langwatch.ai",
          control_plane_url: "https://app.langwatch.ai",
          ...extra,
        }),
      );
    };

    it("survives a save and load round trip", () => {
      saveConfig({
        gateway_url: "g",
        control_plane_url: "c",
        cli_api_key: "sk-lw-lookup01_secret01",
        cli_api_key_scope: { kind: "projects", project_ids: ["proj_a"] },
      });

      const cfg = loadConfig();

      expect(cfg.cli_api_key).toBe("sk-lw-lookup01_secret01");
      expect(cfg.cli_api_key_scope).toEqual({
        kind: "projects",
        project_ids: ["proj_a"],
      });
    });

    it("drops a blank key, and the scope that described it", () => {
      write({
        cli_api_key: "   ",
        cli_api_key_scope: { kind: "organization", project_ids: [] },
      });

      const cfg = loadConfig();

      expect(cfg.cli_api_key).toBeUndefined();
      expect(cfg.cli_api_key_scope).toBeUndefined();
    });

    it("drops a scope in a shape whoami cannot read, keeping the key", () => {
      write({
        cli_api_key: "sk-lw-lookup01_secret01",
        cli_api_key_scope: { kind: "everything" },
      });

      const cfg = loadConfig();

      expect(cfg.cli_api_key).toBe("sk-lw-lookup01_secret01");
      expect(cfg.cli_api_key_scope).toBeUndefined();
    });

    it("drops an organization scope that also carries project ids", () => {
      write({
        cli_api_key: "sk-lw-lookup01_secret01",
        cli_api_key_scope: {
          kind: "organization",
          project_ids: ["proj_a", "proj_b"],
        },
      });

      const cfg = loadConfig();

      expect(cfg.cli_api_key).toBe("sk-lw-lookup01_secret01");
      expect(cfg.cli_api_key_scope).toBeUndefined();
    });

    it("drops an organization's project index holding entries lookups cannot read", () => {
      write({
        organizations: [
          { id: "org_acme", projects: [null, { id: "proj_a", slug: "a", name: "A" }] },
          { id: "org_globex", projects: [{ id: "proj_g", slug: "g", name: "G" }] },
        ],
      });

      const cfg = loadConfig();

      expect(cfg.organizations?.[0]?.projects).toBeUndefined();
      expect(cfg.organizations?.[1]?.projects).toEqual([{ id: "proj_g", slug: "g", name: "G" }]);
    });
  });

  it("env var override changes the path", () => {
    expect(configPath()).toBe(p);
  });

  describe("when LANGWATCH_CLI_CONFIG names a file other than the home's default", () => {
    it("is a config of its own", () => {
      expect(isIsolatedConfig()).toBe(true);
    });

    /** @scenario "The login names the config file it writes" */
    it("is shown by its own path, not as the home's default", () => {
      // os.tmpdir() can sit under $HOME (agent shells), which would read as ~/…
      vi.stubEnv("HOME", path.join(path.dirname(p), "home"));
      try {
        expect(displayConfigPath()).toBe(p);
      } finally {
        vi.unstubAllEnvs();
      }
    });
  });

  describe("when LANGWATCH_CLI_CONFIG names the home's default file", () => {
    it("is the machine's own config, shown under ~", () => {
      process.env.LANGWATCH_CLI_CONFIG = defaultConfigPath();

      expect(isIsolatedConfig()).toBe(false);
      expect(displayConfigPath()).toBe(path.join("~", ".langwatch", "config.json"));
    });
  });

  describe("when LANGWATCH_CLI_CONFIG is unset or blank", () => {
    it.each([undefined, "", "  "])("is not a config of its own (%j)", (value) => {
      if (value === undefined) delete process.env.LANGWATCH_CLI_CONFIG;
      else process.env.LANGWATCH_CLI_CONFIG = value;

      expect(isIsolatedConfig()).toBe(false);
    });
  });

  it("clear removes the file (idempotent on missing)", () => {
    saveConfig({ gateway_url: "x", control_plane_url: "y", access_token: "at" });
    expect(fs.existsSync(p)).toBe(true);
    clearConfig();
    expect(fs.existsSync(p)).toBe(false);
    // Second call must not throw
    expect(() => clearConfig()).not.toThrow();
  });
});

describe("configWriteProblem", () => {
  let prev: string | undefined;
  let root: string;

  beforeEach(() => {
    prev = process.env.LANGWATCH_CLI_CONFIG;
    root = fs.mkdtempSync(path.join(os.tmpdir(), "lw-cfg-probe-"));
  });

  afterEach(() => {
    if (prev === undefined) delete process.env.LANGWATCH_CLI_CONFIG;
    else process.env.LANGWATCH_CLI_CONFIG = prev;
    fs.rmSync(root, { recursive: true, force: true });
  });

  describe("when the config folder is missing", () => {
    /** @scenario "The check writes and removes a probe beside the config" */
    it.skipIf(process.platform === "win32")(
      "creates it owner-only and leaves no probe behind",
      () => {
        const dir = path.join(root, "missing");
        process.env.LANGWATCH_CLI_CONFIG = path.join(dir, "config.json");

        expect(configWriteProblem()).toBeUndefined();
        expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
        expect(fs.readdirSync(dir)).toEqual([]);
      },
    );
  });

  describe("when a file sits where the config folder belongs", () => {
    it("names the reason the config cannot be saved", () => {
      fs.writeFileSync(path.join(root, "blocked"), "");
      process.env.LANGWATCH_CLI_CONFIG = path.join(root, "blocked", "config.json");

      expect(configWriteProblem()).toMatch(/^E(EXIST|NOTDIR): /);
    });
  });
});
