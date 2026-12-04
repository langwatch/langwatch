/**
 * When the healer may re-mint a personal ingest key, and what it rewrites
 * when it does.
 * Feature: specs/ai-governance/cli-wrappers/session-context-hook.feature
 */
import { describe, expect, it, vi } from "vitest";

import { GovernanceCliError } from "../cli-api";
import type { GovernanceConfig } from "../config";
import { type HealDeps, healRevokedIngestKey } from "../ingest-key-heal";

const CACHED = "ik-lw-cachedlookupid_cached-secret";
const CACHED_LOOKUP_ID = "cachedlookupid";
const FRESH = "ik-lw-freshlookupid0_fresh-secret";

function config(over: Partial<GovernanceConfig> = {}): GovernanceConfig {
  return {
    control_plane_url: "https://app.example.com",
    access_token: "lw_at_session",
    default_personal_ingest_keys: {
      claude_code: { secret: CACHED, prefix: CACHED.slice(0, 12) },
    },
    ...over,
  } as GovernanceConfig;
}

function deps(over: Partial<HealDeps> = {}): HealDeps & {
  saveConfig: ReturnType<typeof vi.fn>;
  describeIngestionKey: ReturnType<typeof vi.fn>;
  resolveLiveIngestionKey: ReturnType<typeof vi.fn>;
  installTelemetryWiring: ReturnType<typeof vi.fn>;
} {
  return {
    loadConfig: () => config(),
    saveConfig: vi.fn(),
    isLoggedIn: (cfg: GovernanceConfig) => Boolean(cfg.access_token),
    // A platform from before the cause was recorded: the heal proceeds.
    describeIngestionKey: vi.fn().mockResolvedValue({ status: "unknown", revocationCause: null }),
    resolveLiveIngestionKey: vi.fn().mockResolvedValue({
      token: FRESH,
      prefix: FRESH.slice(0, 12),
      endpoint: "https://app.example.com/api/otel",
      minted: true,
    }),
    installTelemetryWiring: vi.fn().mockReturnValue({
      labels: ["claude telemetry env"],
      warnings: [],
      requiredFailures: [],
    }),
    ...over,
  } as never;
}

describe("healRevokedIngestKey", () => {
  describe("given a signed-in CLI whose cached key was rejected", () => {
    /** @scenario "A rejected personal key is re-minted, rewired and retried" */
    it("re-mints through the resolver, persists the cache, rewires the tool and returns the new target", async () => {
      const d = deps();

      const healed = await healRevokedIngestKey({
        sourceType: "claude_code",
        rejectedToken: CACHED,
        deps: d,
      });

      expect(d.resolveLiveIngestionKey).toHaveBeenCalledWith(
        expect.objectContaining({
          sourceType: "claude_code",
          allowOfflineFallback: false,
        }),
      );
      expect(d.saveConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          default_personal_ingest_keys: expect.objectContaining({
            claude_code: expect.objectContaining({ secret: FRESH }),
          }),
        }),
      );
      expect(d.installTelemetryWiring).toHaveBeenCalledWith(
        expect.objectContaining({ tool: "claude", token: FRESH }),
      );
      expect(healed).toEqual({
        status: "healed",
        target: {
          endpoint: "https://app.example.com/api/otel/v1/logs",
          headers: { Authorization: `Bearer ${FRESH}` },
        },
      });
    });
  });

  describe("given a rejected key cached for a Copilot surface", () => {
    it.each([
      ["copilot_cli", "copilot"],
      ["copilot_vscode", "code"],
    ])("re-mints the %s key and rewires the %s tool", async (sourceType, tool) => {
      const d = deps({
        loadConfig: () =>
          config({
            default_personal_ingest_keys: {
              [sourceType]: { secret: CACHED, prefix: CACHED.slice(0, 12) },
            },
          }),
      });

      const healed = await healRevokedIngestKey({ sourceType, rejectedToken: CACHED, deps: d });

      expect(healed.status).toBe("healed");
      expect(d.resolveLiveIngestionKey).toHaveBeenCalledWith(
        expect.objectContaining({ sourceType }),
      );
      expect(d.installTelemetryWiring).toHaveBeenCalledWith(
        expect.objectContaining({ tool, token: FRESH }),
      );
    });

    it("declines a pinned surface without asking the platform", async () => {
      const d = deps({
        loadConfig: () =>
          config({
            default_personal_ingest_keys: {
              copilot_vscode: { secret: CACHED, prefix: CACHED.slice(0, 12) },
            },
            tool_project_keys: { code: { secret: "sk-lw-pinned", project_id: "p1" } },
          }),
      });

      const healed = await healRevokedIngestKey({
        sourceType: "copilot_vscode",
        rejectedToken: CACHED,
        deps: d,
      });

      expect(healed).toEqual({ status: "declined" });
      expect(d.describeIngestionKey).not.toHaveBeenCalled();
    });
  });

  describe("given a source type no hooked agent posts with", () => {
    it("declines without reading the config", async () => {
      const loadConfig = vi.fn(() => config());
      const healed = await healRevokedIngestKey({
        sourceType: "gemini",
        rejectedToken: CACHED,
        deps: deps({ loadConfig }),
      });

      expect(healed).toEqual({ status: "declined" });
      expect(loadConfig).not.toHaveBeenCalled();
    });
  });

  describe("given a platform that says a person revoked the cached key", () => {
    /** @scenario "A key a person revoked is not re-minted" */
    it("withholds the repair: no mint, no wiring, no cache write", async () => {
      const d = deps({
        describeIngestionKey: vi
          .fn()
          .mockResolvedValue({ status: "revoked", revocationCause: "user" }),
      });

      const healed = await healRevokedIngestKey({
        sourceType: "claude_code",
        rejectedToken: CACHED,
        deps: d,
      });

      expect(healed).toEqual({ status: "withheld" });
      expect(d.describeIngestionKey).toHaveBeenCalledWith(
        expect.anything(),
        CACHED_LOOKUP_ID,
        // A hook on the session's critical path never waits indefinitely.
        expect.objectContaining({ timeoutMs: expect.any(Number) }),
      );
      expect(d.resolveLiveIngestionKey).not.toHaveBeenCalled();
      expect(d.installTelemetryWiring).not.toHaveBeenCalled();
      expect(d.saveConfig).not.toHaveBeenCalled();
    });
  });

  describe("given a platform that says the person's account was suspended", () => {
    it("withholds the repair as it would for a person's revoke", async () => {
      const d = deps({
        describeIngestionKey: vi
          .fn()
          .mockResolvedValue({ status: "revoked", revocationCause: "suspended" }),
      });

      const healed = await healRevokedIngestKey({
        sourceType: "claude_code",
        rejectedToken: CACHED,
        deps: d,
      });

      expect(healed).toEqual({ status: "withheld" });
      expect(d.resolveLiveIngestionKey).not.toHaveBeenCalled();
      expect(d.saveConfig).not.toHaveBeenCalled();
    });
  });

  describe("given a key revoked before the platform recorded causes", () => {
    /** @scenario "A key revoked before the cause was recorded is not re-minted" */
    it("withholds the repair as it would for a person's revoke", async () => {
      const d = deps({
        describeIngestionKey: vi
          .fn()
          .mockResolvedValue({ status: "revoked", revocationCause: null }),
      });

      const healed = await healRevokedIngestKey({
        sourceType: "claude_code",
        rejectedToken: CACHED,
        deps: d,
      });

      expect(healed).toEqual({ status: "withheld" });
      expect(d.resolveLiveIngestionKey).not.toHaveBeenCalled();
    });
  });

  describe("given a platform that says the cached key was retired with its session", () => {
    /** @scenario "A key retired with its session is re-minted under the device's current session" */
    it("re-mints under the current session and wires the new key", async () => {
      const d = deps({
        describeIngestionKey: vi
          .fn()
          .mockResolvedValue({ status: "revoked", revocationCause: "session" }),
      });

      const healed = await healRevokedIngestKey({
        sourceType: "claude_code",
        rejectedToken: CACHED,
        deps: d,
      });

      expect(healed.status).toBe("healed");
      expect(d.resolveLiveIngestionKey).toHaveBeenCalledTimes(1);
      expect(d.installTelemetryWiring).toHaveBeenCalledWith(
        expect.objectContaining({ tool: "claude", token: FRESH }),
      );
    });
  });

  describe("given a platform that says the cached key expired with its session", () => {
    /** @scenario "A key whose session expired is re-minted when the device signed in again" */
    it("re-mints, since the device holds a live session the platform answered under", async () => {
      const d = deps({
        describeIngestionKey: vi
          .fn()
          .mockResolvedValue({ status: "revoked", revocationCause: "expired" }),
      });

      const healed = await healRevokedIngestKey({
        sourceType: "claude_code",
        rejectedToken: CACHED,
        deps: d,
      });

      expect(healed.status).toBe("healed");
      expect(d.resolveLiveIngestionKey).toHaveBeenCalledTimes(1);
    });
  });

  describe("given a platform that says the person was offboarded", () => {
    /** @scenario "A session whose person left the organization is retired as offboarded" */
    it("reports the device signed out without spending a mint that would be refused", async () => {
      const d = deps({
        describeIngestionKey: vi.fn().mockResolvedValue({
          status: "revoked",
          revocationCause: "offboarded",
        }),
      });

      const healed = await healRevokedIngestKey({
        sourceType: "claude_code",
        rejectedToken: CACHED,
        deps: d,
      });

      expect(healed.status).toBe("expired");
      expect(d.resolveLiveIngestionKey).not.toHaveBeenCalled();
    });
  });

  describe("given a platform that names any other cause of its own", () => {
    it("re-mints for a rotation and for an older server's cap alike", async () => {
      for (const revocationCause of ["rotation", "cap"]) {
        const d = deps({
          describeIngestionKey: vi.fn().mockResolvedValue({ status: "revoked", revocationCause }),
        });

        const healed = await healRevokedIngestKey({
          sourceType: "claude_code",
          rejectedToken: CACHED,
          deps: d,
        });

        expect(healed.status).toBe("healed");
      }
    });
  });

  describe("given a platform whose status call does not answer", () => {
    /** @scenario "A status call that does not answer ends the heal" */
    it("reports a failure rather than minting past a decision it cannot read", async () => {
      const d = deps({
        describeIngestionKey: vi.fn().mockRejectedValue(
          Object.assign(new Error("The operation was aborted"), {
            name: "TimeoutError",
          }),
        ),
      });

      const healed = await healRevokedIngestKey({
        sourceType: "claude_code",
        rejectedToken: CACHED,
        deps: d,
      });

      // Minting here would replace a key a person may have revoked on
      // purpose, decided on a platform answer that never arrived.
      expect(healed).toEqual({ status: "failed" });
      expect(d.resolveLiveIngestionKey).not.toHaveBeenCalled();
      expect(d.saveConfig).not.toHaveBeenCalled();
    });
  });

  describe("given a platform that refuses the device's session", () => {
    /** @scenario "A signed-out device is told to sign in again" */
    it("reports the session rather than a failure, so the hook can name the repair", async () => {
      const d = deps({
        describeIngestionKey: vi
          .fn()
          .mockRejectedValue(new GovernanceCliError(401, "unauthorized", "signed out")),
      });

      const healed = await healRevokedIngestKey({
        sourceType: "claude_code",
        rejectedToken: CACHED,
        deps: d,
      });

      // The mint after the status call would be refused the same way, so
      // there is nothing to try; only a person signing the machine in again
      // repairs this.
      expect(healed).toEqual({ status: "expired" });
      expect(d.resolveLiveIngestionKey).not.toHaveBeenCalled();
      expect(d.saveConfig).not.toHaveBeenCalled();
    });
  });

  describe("given a CLI that is not signed in", () => {
    /** @scenario "A rejected key with no login to mint with stays silent" */
    it("mints nothing", async () => {
      const d = deps({ loadConfig: () => config({ access_token: undefined }) });

      const healed = await healRevokedIngestKey({
        sourceType: "claude_code",
        rejectedToken: CACHED,
        deps: d,
      });

      expect(healed).toEqual({ status: "declined" });
      expect(d.resolveLiveIngestionKey).not.toHaveBeenCalled();
    });
  });

  describe("given a tool pinned to a project", () => {
    /** @scenario "A tool pinned to a project is not re-minted on the personal path" */
    it("leaves the personal path alone", async () => {
      const d = deps({
        loadConfig: () =>
          config({
            tool_project_keys: {
              claude: { secret: "ik-lw-project-key", project_id: "proj_1" },
            },
          } as Partial<GovernanceConfig>),
      });

      const healed = await healRevokedIngestKey({
        sourceType: "claude_code",
        rejectedToken: "ik-lw-project-key",
        deps: d,
      });

      expect(healed).toEqual({ status: "declined" });
      expect(d.resolveLiveIngestionKey).not.toHaveBeenCalled();
    });
  });

  describe("given a rejected token that is not the cached personal key", () => {
    /** @scenario "A pasted credential is never replaced" */
    it("mints nothing", async () => {
      const d = deps();

      const healed = await healRevokedIngestKey({
        sourceType: "claude_code",
        rejectedToken: "sk-lw-pasted-by-the-user",
        deps: d,
      });

      expect(healed).toEqual({ status: "declined" });
      expect(d.resolveLiveIngestionKey).not.toHaveBeenCalled();
      expect(d.installTelemetryWiring).not.toHaveBeenCalled();
    });
  });

  describe("given a key read out of the agent's wiring that has drifted from the cache", () => {
    const WIRED = "ik-lw-wiredlookupid0_wired-secret";

    /** @scenario "A drifted wired key the platform recognises is re-minted" */
    it("re-mints once the platform confirms the key is this account's, cache identity notwithstanding", async () => {
      const d = deps({
        describeIngestionKey: vi
          .fn()
          .mockResolvedValue({ status: "revoked", revocationCause: "cap" }),
      });

      const healed = await healRevokedIngestKey({
        sourceType: "claude_code",
        rejectedToken: WIRED,
        rejectedTokenSource: "wiring",
        deps: d,
      });

      expect(d.describeIngestionKey).toHaveBeenCalledWith(
        expect.anything(),
        "wiredlookupid0",
        expect.anything(),
      );
      expect(healed).toMatchObject({ status: "healed" });
      expect(d.installTelemetryWiring).toHaveBeenCalledOnce();
    });

    /** @scenario "A drifted wired key is rewired onto the live cached key" */
    it("rewires onto the cached key the platform still lists as live, minting nothing", async () => {
      const d = deps({
        describeIngestionKey: vi
          .fn()
          .mockResolvedValue({ status: "revoked", revocationCause: "cap" }),
        resolveLiveIngestionKey: vi.fn().mockResolvedValue({
          token: CACHED,
          prefix: CACHED.slice(0, 12),
          endpoint: "https://app.example.com/api/otel",
          minted: false,
        }),
      });

      const healed = await healRevokedIngestKey({
        sourceType: "claude_code",
        rejectedToken: WIRED,
        rejectedTokenSource: "wiring",
        deps: d,
      });

      expect(healed).toEqual({
        status: "healed",
        target: {
          endpoint: "https://app.example.com/api/otel/v1/logs",
          headers: { Authorization: `Bearer ${CACHED}` },
        },
      });
      expect(d.installTelemetryWiring).toHaveBeenCalledWith(
        expect.objectContaining({ tool: "claude", token: CACHED }),
      );
      expect(d.saveConfig).not.toHaveBeenCalled();
    });

    /** @scenario "A wired key the platform does not know is not re-minted" */
    it("declines when the platform has no such key of this account's, where a cached key would mint", async () => {
      const d = deps();

      const healed = await healRevokedIngestKey({
        sourceType: "claude_code",
        rejectedToken: WIRED,
        rejectedTokenSource: "wiring",
        deps: d,
      });

      expect(healed).toEqual({ status: "declined" });
      expect(d.resolveLiveIngestionKey).not.toHaveBeenCalled();
      expect(d.installTelemetryWiring).not.toHaveBeenCalled();
      expect(d.saveConfig).not.toHaveBeenCalled();
    });

    /** @scenario "A wired bearer that is not a personal ingest key is not re-minted" */
    it("declines a foreign bearer before asking the platform anything", async () => {
      const d = deps();

      const healed = await healRevokedIngestKey({
        sourceType: "claude_code",
        rejectedToken: "some-other-collectors-token",
        rejectedTokenSource: "wiring",
        deps: d,
      });

      expect(healed).toEqual({ status: "declined" });
      expect(d.describeIngestionKey).not.toHaveBeenCalled();
      expect(d.resolveLiveIngestionKey).not.toHaveBeenCalled();
      expect(d.installTelemetryWiring).not.toHaveBeenCalled();
    });
  });

  describe("given a platform that still lists the cached key as live", () => {
    /** @scenario "A key the platform still lists as live is not re-minted" */
    it("returns nothing, because the 401 means something else", async () => {
      const d = deps({
        resolveLiveIngestionKey: vi.fn().mockResolvedValue({
          token: CACHED,
          prefix: CACHED.slice(0, 12),
          endpoint: "https://app.example.com/api/otel",
          minted: false,
        }),
      });

      const healed = await healRevokedIngestKey({
        sourceType: "claude_code",
        rejectedToken: CACHED,
        deps: d,
      });

      expect(healed).toEqual({ status: "failed" });
      expect(d.saveConfig).not.toHaveBeenCalled();
      expect(d.installTelemetryWiring).not.toHaveBeenCalled();
    });
  });

  describe("given a 401 the device carried no key with", () => {
    /** @scenario "A 401 the device sent no key with is not this key's failure" */
    it("mints nothing, because the rejection is not this key's", async () => {
      const d = deps();

      const healed = await healRevokedIngestKey({
        sourceType: "claude_code",
        rejectedToken: undefined,
        deps: d,
      });

      expect(healed).toEqual({ status: "declined" });
      expect(d.resolveLiveIngestionKey).not.toHaveBeenCalled();
      expect(d.installTelemetryWiring).not.toHaveBeenCalled();
    });
  });

  describe("given wiring that cannot be written", () => {
    it("reports no target rather than a half-wired tool", async () => {
      const cfg = config();
      const d = deps({
        loadConfig: () => cfg,
        installTelemetryWiring: vi.fn().mockReturnValue({
          labels: [],
          warnings: [],
          requiredFailures: ["settings.json is not writable"],
        }),
      });

      const healed = await healRevokedIngestKey({
        sourceType: "claude_code",
        rejectedToken: CACHED,
        deps: d,
      });

      expect(healed).toEqual({ status: "failed" });
      expect(cfg.default_personal_ingest_keys?.claude_code?.secret).toBe(CACHED);
    });
  });

  describe("given wiring that reports no failure but writes no target", () => {
    /** @scenario "Wiring that writes no target leaves the cached key in place" */
    it("puts the cache back on the rejected key, so the next 401 can heal", async () => {
      const cfg = config();
      const d = deps({
        loadConfig: () => cfg,
        installTelemetryWiring: vi.fn().mockReturnValue({
          labels: [],
          warnings: ["could not write ~/.claude/settings.json: EACCES"],
          requiredFailures: [],
        }),
      });

      const healed = await healRevokedIngestKey({
        sourceType: "claude_code",
        rejectedToken: CACHED,
        deps: d,
      });

      expect(healed).toEqual({ status: "failed" });
      // The invariant the next heal depends on: the cache still names the key
      // the collector rejected, so `rejectedToken === cached` holds next time,
      // on disk as well as in memory.
      expect(cfg.default_personal_ingest_keys?.claude_code?.secret).toBe(CACHED);
      expect(d.saveConfig).toHaveBeenLastCalledWith(
        expect.objectContaining({
          default_personal_ingest_keys: expect.objectContaining({
            claude_code: expect.objectContaining({ secret: CACHED }),
          }),
        }),
      );
    });
  });

  describe("given a config file the device cannot write", () => {
    /** @scenario "A key the cache cannot record is not reported as healed" */
    it("reports a failure and leaves the tool on the rejected key", async () => {
      const cfg = config();
      const d = deps({
        loadConfig: () => cfg,
        saveConfig: vi.fn().mockImplementation(() => {
          throw new Error("EACCES: ~/.langwatch/config.yaml");
        }),
      });

      const healed = await healRevokedIngestKey({
        sourceType: "claude_code",
        rejectedToken: CACHED,
        deps: d,
      });

      expect(healed).toEqual({ status: "failed" });
      // A key the cache never recorded would be rejected by the next heal as
      // someone else's, so the tool is left on the one the cache does name.
      expect(d.installTelemetryWiring).not.toHaveBeenCalled();
      expect(cfg.default_personal_ingest_keys?.claude_code?.secret).toBe(CACHED);
    });
  });
});
