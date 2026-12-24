/**
 * A device login's revalidation refused with 403 (tasks#1132), through the real resolver, session
 * API and config store: only the network (`fetch`), the config home and the folder's .env are
 * stand-ins. Feature: specs/ai-governance/cli-onboarding/me-credentials.feature
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolveCredentials, SESSION_REVALIDATE_WINDOW_MS } from "../apiKey";

// The developer's own .env must not answer instead of the login under test.
vi.mock("dotenv", () => ({ config: vi.fn(() => ({ parsed: {} })) }));

const ENDPOINT = "https://langwatch.test";
const LOGIN_KEY = "sk-lw-lookup01_secret01";
const ISOLATED_ENV = [
  "LANGWATCH_API_KEY",
  "LANGWATCH_ENDPOINT",
  "LANGWATCH_PROJECT_ID",
  "LANGWATCH_CLI_CONFIG",
];

/** A device login whose cached key's validation is past the window. */
const staleLogin = () => ({
  control_plane_url: ENDPOINT,
  gateway_url: "https://gateway.langwatch.test",
  access_token: "lw_at_test",
  refresh_token: "lw_rt_test",
  cli_api_key: LOGIN_KEY,
  cli_api_key_scope: { kind: "organization", project_ids: [] },
  personal_project: {
    id: "proj_1",
    slug: "personal-x",
    name: "Personal Workspace",
    validated_at: Math.floor((Date.now() - SESSION_REVALIDATE_WINDOW_MS - 60_000) / 1000),
  },
});

/** The control plane refusing the personal-project revalidation with this 403 body. */
const refusingRevalidation = (body: { error: string; error_description: string }) =>
  vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.pathname !== "/api/auth/cli/personal-project") {
      return new Response(null, { status: 404 });
    }
    return new Response(JSON.stringify(body), {
      status: 403,
      headers: { "Content-Type": "application/json" },
    });
  });

describe("given a device login whose cached key's validation is past the window", () => {
  let configDir: string;
  let configFile: string;
  let savedEnv: Record<string, string | undefined>;
  let errorSpy: ReturnType<typeof vi.spyOn>;
  let exitSpy: ReturnType<typeof vi.spyOn>;

  const storedConfig = (): Record<string, unknown> =>
    JSON.parse(fs.readFileSync(configFile, "utf8")) as Record<string, unknown>;

  beforeEach(() => {
    savedEnv = Object.fromEntries(ISOLATED_ENV.map((name) => [name, process.env[name]]));
    for (const name of ISOLATED_ENV) delete process.env[name];
    configDir = fs.mkdtempSync(path.join(os.tmpdir(), "lw-revalidation-"));
    configFile = path.join(configDir, "config.json");
    process.env.LANGWATCH_CLI_CONFIG = configFile;
    fs.writeFileSync(configFile, JSON.stringify(staleLogin(), null, 2));

    vi.spyOn(console, "log").mockImplementation(() => undefined);
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("process.exit called");
    }) as never);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    for (const [name, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(configDir, { recursive: true, force: true });
  });

  describe("when the revalidation is refused with 403 for missing access", () => {
    /** @scenario a revalidation refused with 403 keeps the login and the last-known key */
    it("keeps the saved login, answers with the last-known key and leaves the clock alone", async () => {
      const fetchStub = refusingRevalidation({
        error: "forbidden",
        error_description: "Forbidden",
      });
      vi.stubGlobal("fetch", fetchStub);
      const before = fs.readFileSync(configFile, "utf8");

      const resolved = await resolveCredentials();

      expect(fetchStub).toHaveBeenCalled();
      expect(resolved.apiKey).toBe(LOGIN_KEY);
      expect(fs.readFileSync(configFile, "utf8")).toBe(before);
      expect(storedConfig()).toMatchObject({
        cli_api_key: LOGIN_KEY,
        cli_api_key_scope: { kind: "organization", project_ids: [] },
        personal_project: { id: "proj_1" },
      });
      expect(exitSpy).not.toHaveBeenCalled();
    });
  });

  describe("when the revalidation is refused because the membership ended", () => {
    /** @scenario a revalidation refused because the membership ended signs the user out */
    it("deletes the personal project, the login key and its scope, and reports not logged in", async () => {
      vi.stubGlobal(
        "fetch",
        refusingRevalidation({
          error: "membership_ended",
          error_description: "Your access to this organization has ended.",
        }),
      );

      await expect(resolveCredentials()).rejects.toThrow("process.exit called");

      const stored = storedConfig();
      expect(stored).not.toHaveProperty("personal_project");
      expect(stored).not.toHaveProperty("cli_api_key");
      expect(stored).not.toHaveProperty("cli_api_key_scope");
      expect(errorSpy.mock.calls.flat().join("\n")).toContain("you're not logged in");
    });
  });
});
