/**
 * Persists langwatch CLI governance credentials at ~/.langwatch/config.json
 * (mode 0600, atomic rename on save), mirroring `POST /api/auth/cli/exchange`
 * plus a few client-side fields.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type { PlatformToolPolicyMap } from "./platform-tool-policy";

/** Where a CLI runs from: the node binary and the entry script, both absolute. */
export interface CliLocation {
  node: string;
  entry: string;
}

/** What a login key reaches in one organization, as the exchange reported it. */
export interface CliApiKeyScope {
  kind: "organization" | "projects";
  project_ids: string[];
  /** The permission slugs the key was minted with; absent when the login predates the field. */
  permissions?: string[];
}

/** A project in the index the CLI keeps of what each organization's login key reaches. */
export interface IndexedProject {
  id: string;
  slug: string;
  name: string;
}

/**
 * One organization a multi-organization login reaches: its own key, what the key reaches, the
 * person's seat role at mint time, and the projects the key listed last.
 * @see specs/ai-gateway/governance/cli-login-organizations.feature
 */
export interface LoginOrganization {
  id: string;
  name?: string;
  slug?: string;
  /** The seat role when the key was minted (ADMIN, MEMBER, EXTERNAL); the live role decides. */
  role?: string;
  cli_api_key?: string;
  cli_api_key_scope?: CliApiKeyScope;
  personal_project?: IndexedProject;
  /** The projects this organization's key listed last; refreshed when a lookup misses. */
  projects?: IndexedProject[];
}

/** What the login was approved to reach. */
export type LoginReach =
  | { kind: "all" }
  | { kind: "organizations"; organization_ids: string[] }
  | { kind: "projects"; project_ids: string[] };

/** Why a login lost an organization: an admin revoked it, the person left, or its limit ran out. */
export type RemovedReason = "revoked" | "offboarded" | "expired";

/** An organization the login lost, kept so a command there says why. */
export interface RemovedOrganization {
  id: string;
  name?: string;
  slug?: string;
  /** A `RemovedReason`, or a reason a newer server added. */
  reason: string;
  /** For an expired part, the organization's session limit in days. */
  session_limit_days?: number;
}

export interface GovernanceConfig {
  /** AI Gateway base URL (e.g. https://gateway.langwatch.ai). */
  gateway_url: string;
  /** Control plane base URL (e.g. https://app.langwatch.ai). */
  control_plane_url: string;

  /** Short-lived bearer for the gateway. */
  access_token?: string;
  /** Long-lived token for refreshing access_token. */
  refresh_token?: string;
  /** Unix epoch (seconds) when access_token expires. */
  expires_at?: number;

  user?: { id?: string; email?: string; name?: string };
  organization?: { id?: string; slug?: string; name?: string };
  default_personal_vk?: { id?: string; secret?: string; prefix?: string };

  /**
   * The user's personal workspace project, delivered at login. `api_key`
   * is what API-calling commands authenticate with when no
   * `LANGWATCH_API_KEY` is set anywhere.
   */
  personal_project?: {
    id?: string;
    slug?: string;
    name?: string;
    api_key?: string;
    /**
     * Unix epoch (seconds) the device session was last confirmed live for
     * this cached key, so a stolen config can't work forever. See
     * cli/utils/apiKey.ts resolveSessionProjectKey.
     */
    validated_at?: number;
  };

  /**
   * The user-scoped API key minted for this login, reaching every project
   * picked on the authorize screen. Absent for a legacy server; the
   * resolver falls back to `personal_project.api_key`.
   */
  cli_api_key?: string;

  /**
   * What `cli_api_key` reaches, as the exchange reported it. `organization`
   * means every project of the organization, now and later; `projects` means
   * the listed ids only. Read by `langwatch whoami` to summarise the login.
   */
  cli_api_key_scope?: CliApiKeyScope;

  /**
   * Every organization a multi-organization login reaches, each with its own key. Absent on a
   * login made before one login reached several organizations; the fields above then describe
   * its one organization, and they always mirror the home organization.
   */
  organizations?: LoginOrganization[];
  /** What the multi-organization login was approved to reach. */
  login_reach?: LoginReach;
  /** The machine name and the approval time (epoch seconds) of the login, for its messages. */
  login_device?: string;
  login_approved_at?: number;
  /** Unix epoch (seconds) a multi-organization login was last confirmed live by a refresh. */
  login_validated_at?: number;
  /** Organizations the login lost, with the reason, kept for the login's life. */
  removed_organizations?: RemovedOrganization[];
  /** The default project, set by `langwatch switch` or the question after login. */
  default_project?: { id: string; organization_id: string };
  /** The default organization, set by `langwatch switch --org`. */
  default_organization?: { id: string };

  /**
   * Personal ingest keys (write-only, `ik-lw-{lookupId}_{secret}`), keyed by
   * the tool's source_type slug so each wrapped tool surfaces as its own
   * ingestion source. A secret that doesn't parse as `ik-lw-` is user-pinned.
   */
  default_personal_ingest_keys?: Record<string, { id?: string; secret?: string; prefix?: string }>;

  /**
   * Per-tool project scope, written by `instrument <tool> --project/--key`
   * and removed by `--personal`/`logout`. `project_id`/`project_slug` are
   * absent when pasted (`--key`) rather than minted.
   */
  tool_project_keys?: Record<
    string,
    {
      secret: string;
      project_id?: string;
      project_slug?: string;
      endpoint?: string;
    }
  >;

  /**
   * Persistent answer to the post-login "save export block to your shell
   * rc?" prompt. `skip` = never ask again; undefined = ask each login. The
   * "not now" answer doesn't persist.
   */
  shell_rc_preference?: "skip";

  /**
   * Unix epoch (seconds) of the last failed plugin-install attempt.
   * Suppresses retrying for a day. Cleared by a successful install; absent
   * means never failed or last attempt succeeded.
   */
  claude_plugin_last_failure?: number;

  /**
   * Unix epoch (seconds) of the last plugin-update check. Claude Code
   * leaves auto-update off for third-party marketplaces, so the wrapper
   * checks at most once a day. Absent = never checked.
   */
  claude_plugin_last_update_check?: number;

  /**
   * Absolute paths of the node binary and entry script this CLI last ran
   * under, so a caller with no PATH resolution (e.g. the Claude Code plugin
   * launcher) can still find it; a stale, no-longer-existing record is skipped.
   */
  cli_location?: CliLocation;

  /**
   * Per-wrapped-tool routing mode — "gateway" (AI Gateway proxy), "ingestion"
   * (tool's native OTel exporter), or "ask" (re-prompt, the default). The two
   * are mutually exclusive: combining them double-counts both traces and cost.
   */
  tool_mode?: Record<string, "gateway" | "ingestion" | "ask">;

  /**
   * Per-(org, tool) path policy cached from login bootstrap, gating which
   * paths the wrapper offers. Absent for a legacy/offline CLI;
   * `resolvePlatformToolPolicy` then falls back to hardcoded defaults.
   */
  tool_policies?: PlatformToolPolicyMap;

  /**
   * Persistent opt-out from the background command daemon. Absent = on;
   * `LANGWATCH_NO_DAEMON` takes precedence when both are set. Also read
   * directly by cli/daemon/eligibility.ts — keep the field name in sync.
   */
  daemon?: "on" | "off";

  /**
   * The agent last chosen by `langwatch agent tunnel`, keyed by project
   * directory, so the next run in the same folder skips the picker.
   * `--agent` always overrides.
   */
  agent_dev_agents?: Record<string, string>;
}

function defaults(): GovernanceConfig {
  // This only seeds the initial shape when no config file exists yet, at
  // boot before login; `resolveControlPlaneEndpoint()` in resolveEndpoint.ts
  // is the source of truth at command boundaries.
  const cp = process.env.LANGWATCH_ENDPOINT ?? "https://app.langwatch.ai";
  const explicitGw = process.env.LANGWATCH_GATEWAY_URL;
  // Self-hosted detection: a localhost LANGWATCH_ENDPOINT with no gateway
  // override defaults to the local AI gateway port (see langwatch/CLAUDE.md
  // `make service svc=aigateway`), so self-hosted installs route locally.
  const gw =
    explicitGw ??
    (/^https?:\/\/(localhost|127\.0\.0\.1)/.test(cp)
      ? "http://localhost:5563"
      : "https://gateway.langwatch.ai");
  return { gateway_url: gw, control_plane_url: cp };
}

/**
 * Canonical personal-VK secret prefix, mirroring the control plane's
 * `vk-lw-<ULID>` minting format. The gateway rejects anything else as
 * malformed_key, so a legacy-format secret 401s every `langwatch <tool>` call.
 */
const VK_SECRET_PREFIX = "vk-lw-";

/**
 * Whether a stored secret is in the format the current gateway can
 * parse. Legacy secrets minted before the format change fail this and
 * must be re-issued via a fresh login.
 */
export function isCanonicalVkSecret(secret: string | undefined): boolean {
  return !!secret && secret.startsWith(VK_SECRET_PREFIX);
}

/** Whether a stored `cli_api_key_scope` is in the shape `whoami` can read. */
function isWellFormedCliKeyScope(scope: GovernanceConfig["cli_api_key_scope"]): boolean {
  if (!scope) return false;
  if (scope.kind !== "organization" && scope.kind !== "projects") return false;
  if (!Array.isArray(scope.project_ids)) return false;
  if (!scope.project_ids.every((id) => typeof id === "string")) return false;
  // An organization scope carries no project ids by definition. A scope
  // holding both would have `whoami` report "whole organization" while the
  // list says otherwise, so refuse it as malformed.
  if (scope.kind === "organization" && scope.project_ids.length > 0) {
    return false;
  }
  return true;
}

/** A project index lookups can read: each entry has a string id. Else it is re-listed. */
function isWellFormedProjectIndex(projects: unknown): boolean {
  return (
    Array.isArray(projects) &&
    projects.every(
      (project: unknown) =>
        typeof project === "object" &&
        project !== null &&
        typeof (project as { id?: unknown }).id === "string",
    )
  );
}

/** Drops hand-edited organization entries the resolver could not use, and blank keys. */
function sanitizeLoginOrganizations(cfg: GovernanceConfig): void {
  if (cfg.organizations === undefined) return;
  if (!Array.isArray(cfg.organizations)) {
    delete cfg.organizations;
    return;
  }
  cfg.organizations = cfg.organizations
    .filter((org) => typeof org?.id === "string" && org.id !== "")
    .map((org) => {
      const clean = { ...org };
      if (typeof clean.cli_api_key !== "string" || clean.cli_api_key.trim() === "") {
        delete clean.cli_api_key;
        delete clean.cli_api_key_scope;
      } else if (!isWellFormedCliKeyScope(clean.cli_api_key_scope)) {
        delete clean.cli_api_key_scope;
      }
      if (!isWellFormedProjectIndex(clean.projects)) delete clean.projects;
      return clean;
    });
  if (!Array.isArray(cfg.removed_organizations)) delete cfg.removed_organizations;
}

/**
 * Returns the absolute path to the config file. Override with
 * LANGWATCH_CLI_CONFIG for tests / non-default homes.
 */
export function configPath(): string {
  const env = process.env.LANGWATCH_CLI_CONFIG;
  if (env) return env;
  return defaultConfigPath();
}

/** Where the config lives when nothing relocates it. */
export function defaultConfigPath(): string {
  return path.join(os.homedir(), ".langwatch", "config.json");
}

/** The config path as shown to a person: the home is written `~`. */
export function displayConfigPath(): string {
  const file = configPath();
  const home = os.homedir();
  return file.startsWith(`${home}${path.sep}`) ? `~${file.slice(home.length)}` : file;
}

/**
 * True when LANGWATCH_CLI_CONFIG names a non-default config. The home's tool wiring belongs to the
 * default config's login, so an isolated login (test, dogfood, second account) never rewrites it.
 */
export function isIsolatedConfig(): boolean {
  const env = process.env.LANGWATCH_CLI_CONFIG?.trim();
  if (!env) return false;
  return path.resolve(env) !== path.resolve(defaultConfigPath());
}

/**
 * Read the config from disk, merging in defaults for missing keys.
 * Deliberately re-read on EVERY call, with no in-process cache — see
 * cli/daemon/identity.ts.
 */
export function loadConfig(): GovernanceConfig {
  const p = configPath();
  if (!fs.existsSync(p)) return defaults();
  try {
    const text = fs.readFileSync(p, "utf8");
    const parsed = JSON.parse(text) as Partial<GovernanceConfig>;
    const cfg = { ...defaults(), ...parsed };
    // Drop a legacy-format personal VK secret on load; the next login
    // persists a fresh `vk-lw-` one. Canonical secrets are never touched.
    if (cfg.default_personal_vk && !isCanonicalVkSecret(cfg.default_personal_vk.secret)) {
      delete cfg.default_personal_vk;
    }
    // Same reasoning for a hand-edited project pin missing its `secret`.
    if (cfg.tool_project_keys) {
      cfg.tool_project_keys = Object.fromEntries(
        Object.entries(cfg.tool_project_keys).filter(
          ([, pin]) => typeof pin?.secret === "string" && pin.secret !== "",
        ),
      );
    }
    // A blank or non-string `cli_api_key` is a hand-edit, not a credential;
    // drop it and its scope so the resolver degrades to the personal-project path.
    if (typeof cfg.cli_api_key !== "string" || cfg.cli_api_key.trim() === "") {
      delete cfg.cli_api_key;
      delete cfg.cli_api_key_scope;
    } else if (!isWellFormedCliKeyScope(cfg.cli_api_key_scope)) {
      delete cfg.cli_api_key_scope;
    }
    sanitizeLoginOrganizations(cfg);
    return cfg;
  } catch (err) {
    throw new Error(`Failed to parse ${p}: ${(err as Error).message}`);
  }
}

/** Write the config atomically (tmp file + rename) with mode 0600. */
export function saveConfig(cfg: GovernanceConfig): void {
  const p = configPath();
  const dir = path.dirname(p);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = p + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, p);
}

/** Room the write check asks for: about what a session with keys for every tool takes. */
const WRITE_CHECK_BYTES = 16 * 1024;

/**
 * Why the config could not be saved right now, or nothing when it can. Written the way
 * `saveConfig` writes, so a read-only folder or a full disk is caught before the CLI asks the
 * server for a credential it would then lose.
 */
export function configWriteProblem(): string | undefined {
  const p = configPath();
  const probe = `${p}.${process.pid}.probe`;
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
    fs.writeFileSync(probe, Buffer.alloc(WRITE_CHECK_BYTES), { mode: 0o600 });
    fs.unlinkSync(probe);
    return undefined;
  } catch (err) {
    removeProbe(probe);
    // Node's message already leads with the code: "ENOSPC: no space left on device, open …".
    return err instanceof Error ? err.message : String(err);
  }
}

/** Best-effort: a folder that refused the probe may refuse removing it too. */
function removeProbe(probe: string): void {
  try {
    fs.rmSync(probe, { force: true });
  } catch {
    void 0;
  }
}

/**
 * The CLI cannot save its config, so it stops before asking the server for a credential: a token
 * rotated or a key issued now would be lost the moment this run ends.
 */
export class ConfigNotWritableError extends Error {
  readonly code = "config_not_writable";
  constructor(readonly reason: string) {
    super(
      `LangWatch cannot save ${displayConfigPath()} (${reason}). Free some disk space or fix ` +
        "that folder's permissions, then run this again. Nothing was changed on the server.",
    );
    this.name = "ConfigNotWritableError";
  }
}

/**
 * Says, on stderr, that a credential the server just issued could not be saved, so the person
 * learns why the next run asks the server again instead of finding out from a pile of keys.
 */
export function warnUnsavedCredential(what: string, err: unknown): void {
  const reason = err instanceof Error ? err.message : String(err);
  process.stderr.write(
    `langwatch: ${what} could not be saved to ${displayConfigPath()} (${reason}).\n`,
  );
}

/** Refuses with `ConfigNotWritableError` when the config cannot be saved right now. */
export function assertConfigWritable(check: () => string | undefined = configWriteProblem): void {
  const problem = check();
  if (problem) throw new ConfigNotWritableError(problem);
}

/** Delete the config file; idempotent. */
export function clearConfig(): void {
  const p = configPath();
  try {
    fs.unlinkSync(p);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
}

/** Whether a loaded config has live credentials. */
export function isLoggedIn(cfg: GovernanceConfig | null | undefined): boolean {
  return !!cfg && !!cfg.access_token;
}

const withoutTrailingSlash = (url: string): string => url.trim().replace(/\/+$/, "");

/**
 * The gateway saved beside `endpoint`'s control plane, or undefined: never the Cloud seed, and
 * never a gateway saved for another endpoint, so a key aimed elsewhere by the environment is
 * not sent to the login's gateway (specs/typescript-sdk/cli-models-commands.feature).
 */
export function savedGatewayUrl({ endpoint }: { endpoint: string }): string | undefined {
  const p = configPath();
  if (!fs.existsSync(p)) return undefined;
  try {
    const parsed = JSON.parse(fs.readFileSync(p, "utf8")) as {
      gateway_url?: unknown;
      control_plane_url?: unknown;
    };
    if (typeof parsed.gateway_url !== "string" || parsed.gateway_url.trim() === "")
      return undefined;
    if (typeof parsed.control_plane_url !== "string") return undefined;
    return withoutTrailingSlash(parsed.control_plane_url) === withoutTrailingSlash(endpoint)
      ? parsed.gateway_url
      : undefined;
  } catch {
    return undefined;
  }
}
