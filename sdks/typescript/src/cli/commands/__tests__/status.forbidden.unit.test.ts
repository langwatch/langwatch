/**
 * `langwatch status` refused by the platform (tasks#1132), driven through the real credential
 * resolver, API client and services: only the network (`fetch`), the config home and the folder's
 * .env are stand-ins.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { statusCommand } from "../status";

// The developer's own .env must not add a key or a project to the run under test.
vi.mock("dotenv", () => ({ config: vi.fn(() => ({ parsed: {} })) }));

// buildProgram() reads the tsup-injected build constant; vitest has no bundler define.
(globalThis as Record<string, unknown>).__CLI_VERSION__ ??= "0.0.0-test";

class ProcessExitError extends Error {
  constructor(public code: number) {
    super(`process.exit(${code})`);
  }
}

/** Agent-mode variables flip status to compact JSON and skip the human diagnostic under test. */
const ISOLATED_ENV = [
  "CLAUDECODE",
  "CLAUDE_CODE",
  "CURSOR_AGENT",
  "GITHUB_COPILOT",
  "AMAZON_Q",
  "LW_AGENT_MODE",
  "LANGWATCH_AGENT_MODE",
  "LANGWATCH_API_KEY",
  "LANGWATCH_ENDPOINT",
  "LANGWATCH_PROJECT_ID",
  "LANGWATCH_CLI_CONFIG",
];

/** The paths the typed client sends; the rest of status goes through raw `fetch`. */
const TYPED_CLIENT_PATHS = ["/api/v1/evaluators", "/api/v1/scenarios", "/api/v1/dataset"];

/** Answers every request with a body-less refusal: 401 on `unauthorizedPaths`, 403 elsewhere. */
const refusingFetch = ({ unauthorizedPaths = [] as string[] } = {}) =>
  vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return unauthorizedPaths.includes(url.pathname)
      ? new Response(null, { status: 401, statusText: "Unauthorized" })
      : new Response(null, { status: 403, statusText: "Forbidden" });
  });

describe("given langwatch status runs with a project key the platform refuses", () => {
  let configDir: string;
  let savedEnv: Record<string, string | undefined>;
  let consoleLogSpy: ReturnType<typeof vi.spyOn>;

  // The diagnostic only: stderr carries the identity notice, whose "Switch: langwatch login" is
  // not advice to sign in again.
  const printed = () => consoleLogSpy.mock.calls.flat().join("\n");

  beforeEach(() => {
    savedEnv = Object.fromEntries(ISOLATED_ENV.map((name) => [name, process.env[name]]));
    for (const name of ISOLATED_ENV) delete process.env[name];
    configDir = fs.mkdtempSync(path.join(os.tmpdir(), "lw-status-forbidden-"));
    process.env.LANGWATCH_CLI_CONFIG = path.join(configDir, "config.json");
    process.env.LANGWATCH_API_KEY = "sk-lw-test";
    process.env.LANGWATCH_ENDPOINT = "https://langwatch.test";

    vi.spyOn(process, "exit").mockImplementation((code) => {
      throw new ProcessExitError((code as number) ?? 0);
    });
    consoleLogSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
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

  describe("when every request is refused with a 403 and no body", () => {
    beforeEach(() => {
      vi.stubGlobal("fetch", refusingFetch());
    });

    /** @scenario "langwatch status reads refusals as missing access, not an expired login" */
    it("says the key works but lacks access, and never tells the person to log in again", async () => {
      await expect(statusCommand()).rejects.toThrow(ProcessExitError);

      expect(printed()).toContain("lacks access to this project's resources");
      expect(printed()).not.toContain("langwatch login");
    });
  });

  describe("when some requests are refused with a 401 and the rest with a 403", () => {
    beforeEach(() => {
      vi.stubGlobal("fetch", refusingFetch({ unauthorizedPaths: TYPED_CLIENT_PATHS }));
    });

    it("tells the person to log in again, not that the key merely lacks access", async () => {
      await expect(statusCommand()).rejects.toThrow(ProcessExitError);

      expect(printed()).toContain("langwatch login");
      expect(printed()).not.toContain("lacks access to this project's resources");
    });
  });
});
