/**
 * `langwatch pii redact` and `langwatch pii restore`. Credentials come from
 * the environment, read by the CLI's own resolver, with HOME and the CLI
 * config moved to a temp folder; only the HTTP calls are doubled.
 *
 * @see specs/typescript-sdk/cli-pii.feature
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { piiRedactCommand } from "../redact";
import { piiRestoreCommand } from "../restore";

class ProcessExitError extends Error {
  constructor(public code: number) {
    super(`process.exit(${code})`);
  }
}

const ENDPOINT = "https://app.langwatch.test";
const API_KEY = "sk-lw-piiclitest";
const REDACT_URL = `${ENDPOINT}/api/v1/pii/redact`;
const ENV_KEYS = [
  "HOME",
  "LANGWATCH_API_KEY",
  "LANGWATCH_ENDPOINT",
  "LANGWATCH_CLI_CONFIG",
  "LANGWATCH_PROJECT_ID",
] as const;

describe("langwatch pii", () => {
  let dir: string;
  let savedEnv: Record<string, string | undefined>;
  let redactAnswer: Record<string, unknown>;
  let requests: Array<{ url: string; headers: Headers; body: any }>;
  let stdout: string;

  const redactRequests = () => requests.filter((request) => request.url === REDACT_URL);

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "lw-pii-"));
    savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
    process.env.HOME = dir;
    process.env.LANGWATCH_CLI_CONFIG = path.join(dir, ".langwatch", "config.json");
    process.env.LANGWATCH_API_KEY = API_KEY;
    process.env.LANGWATCH_ENDPOINT = ENDPOINT;
    process.env.LANGWATCH_PROJECT_ID = "project_cli_test";

    requests = [];
    redactAnswer = { texts: [], mapping: {}, mappingId: "pii_map_1", entities: [] };
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : input.toString();
      requests.push({
        url,
        headers: new Headers(init?.headers),
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      });
      if (url !== REDACT_URL) return new Response("{}", { status: 404 });
      return new Response(JSON.stringify(redactAnswer), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    stdout = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: any) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(process, "exit").mockImplementation((code) => {
      throw new ProcessExitError(code as number);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  describe("redact", () => {
    /** @scenario "redact reads the API key and endpoint the way every command does" */
    it("posts to the endpoint from the environment with the key from the environment", async () => {
      redactAnswer = { ...redactAnswer, texts: ["[NAME_1] wrote"] };

      await piiRedactCommand({ text: "Alice Smith wrote" });

      const [request] = redactRequests();
      expect(request).toBeDefined();
      expect(JSON.stringify([...request!.headers.entries()])).toContain(API_KEY);
      expect(request!.body.texts).toEqual(["Alice Smith wrote"]);
    });

    /** @scenario "redact saves the mapping with its mappingId" */
    it("prints the redacted text and writes the mappingId with the full mapping", async () => {
      const mappingOut = path.join(dir, "mapping.json");
      redactAnswer = {
        texts: ["[NAME_1] met [NAME_2]"],
        mapping: { "[NAME_1]": "Alice Smith", "[NAME_2]": "Bob Jones" },
        mappingId: "pii_map_1",
        entities: [{ placeholder: "[NAME_2]", type: "NAME", index: 0, start: 16, end: 25 }],
      };

      const result = await piiRedactCommand(
        { mappingOut, level: "essential" },
        { readInput: async () => "Alice Smith met Bob Jones" },
      );

      expect(redactRequests()[0]!.body).toEqual({
        texts: ["Alice Smith met Bob Jones"],
        level: "essential",
      });
      expect(JSON.parse(fs.readFileSync(mappingOut, "utf8"))).toEqual({
        mappingId: "pii_map_1",
        mapping: { "[NAME_1]": "Alice Smith", "[NAME_2]": "Bob Jones" },
      });
      expect(fs.statSync(mappingOut).mode & 0o777).toBe(0o600);
      expect(result?.data).toEqual(
        expect.objectContaining({
          text: "[NAME_1] met [NAME_2]",
          mappingId: "pii_map_1",
          mappingFile: mappingOut,
        }),
      );
      result?.table();
      expect(stdout).toBe("[NAME_1] met [NAME_2]\n");
    });

    /** @scenario "redact sends the mapping and mappingId of an earlier call back" */
    it("sends the mappingId and mapping from the file back and keeps the id", async () => {
      const mappingFile = path.join(dir, "mapping.json");
      fs.writeFileSync(
        mappingFile,
        JSON.stringify({ mappingId: "pii_map_1", mapping: { "[NAME_1]": "Alice Smith" } }),
      );
      redactAnswer = {
        texts: ["[NAME_1] called [NAME_2]"],
        mapping: { "[NAME_1]": "Alice Smith", "[NAME_2]": "Bob Jones" },
        mappingId: "pii_map_1",
        entities: [],
      };

      await piiRedactCommand({
        text: "Alice Smith called Bob Jones",
        mapping: mappingFile,
        mappingOut: mappingFile,
      });

      expect(redactRequests()[0]!.body).toEqual({
        texts: ["Alice Smith called Bob Jones"],
        level: "strict",
        mapping: { "[NAME_1]": "Alice Smith" },
        mappingId: "pii_map_1",
      });
      expect(JSON.parse(fs.readFileSync(mappingFile, "utf8"))).toEqual({
        mappingId: "pii_map_1",
        mapping: { "[NAME_1]": "Alice Smith", "[NAME_2]": "Bob Jones" },
      });
    });

    /** @scenario "redact reads an older plain mapping file" */
    it("sends the mapping of a plain file and no mappingId", async () => {
      const mappingFile = path.join(dir, "old.json");
      fs.writeFileSync(mappingFile, JSON.stringify({ "[NAME_1]": "Alice Smith" }));
      redactAnswer = {
        texts: ["[NAME_1] met [NAME_2]"],
        mapping: { "[NAME_1]": "Alice Smith", "[NAME_2]": "Bob Jones" },
        mappingId: "pii_map_1",
        entities: [],
      };

      await piiRedactCommand({ text: "Alice Smith met Bob Jones", mapping: mappingFile });

      expect(redactRequests()[0]!.body).toEqual({
        texts: ["Alice Smith met Bob Jones"],
        level: "strict",
        mapping: { "[NAME_1]": "Alice Smith" },
      });
    });

    /** @scenario "redact refuses an answer under another mappingId" */
    it("exits non-zero and prints nothing when the answer has another mappingId", async () => {
      const mappingFile = path.join(dir, "mapping.json");
      fs.writeFileSync(mappingFile, JSON.stringify({ mappingId: "pii_map_1", mapping: {} }));
      redactAnswer = { texts: ["x"], mapping: {}, mappingId: "pii_map_2", entities: [] };

      await expect(piiRedactCommand({ text: "x", mapping: mappingFile })).rejects.toThrow(
        ProcessExitError,
      );
      expect(stdout).toBe("");
    });

    /** @scenario "redact refuses an unknown level before calling the platform" */
    it("refuses an unknown level before calling the platform", async () => {
      await expect(piiRedactCommand({ text: "x", level: "max" })).rejects.toThrow(
        ProcessExitError,
      );
      expect(requests).toEqual([]);
    });
  });

  describe("restore", () => {
    /** @scenario "restore runs locally and keeps JSON valid" */
    it("restores text locally, keeping JSON valid", async () => {
      const mapping = path.join(dir, "m.json");
      fs.writeFileSync(mapping, JSON.stringify({ "[NAME_1]": 'Bob "B" Jones' }));

      const plain = await piiRestoreCommand({ mapping, text: "Hi [NAME_1] and [NAME_9]" });
      expect(plain?.data).toEqual({ text: 'Hi Bob "B" Jones and [NAME_9]' });

      const json = await piiRestoreCommand(
        { mapping },
        { readInput: async () => '{"to": "[NAME_1]"}' },
      );
      expect(JSON.parse((json?.data as { text: string }).text)).toEqual({ to: 'Bob "B" Jones' });
      expect(requests).toEqual([]);
    });

    /** @scenario "restore checks the mappingId when one is given" */
    it("restores under the same mappingId and refuses another", async () => {
      const mapping = path.join(dir, "m.json");
      fs.writeFileSync(
        mapping,
        JSON.stringify({ mappingId: "pii_map_1", mapping: { "[EMAIL_1]": "maria@acme.com" } }),
      );

      const same = await piiRestoreCommand({ mapping, mappingId: "pii_map_1", text: "To [EMAIL_1]" });
      expect(same?.data).toEqual({ text: "To maria@acme.com" });

      const noId = await piiRestoreCommand({ mapping, text: "To [EMAIL_1]" });
      expect(noId?.data).toEqual({ text: "To maria@acme.com" });

      await expect(
        piiRestoreCommand({ mapping, mappingId: "pii_map_2", text: "To [EMAIL_1]" }),
      ).rejects.toThrow(ProcessExitError);
      expect(requests).toEqual([]);
    });

    /** @scenario "restore refuses a file that is not a mapping" */
    it("refuses a mapping file that is not an object of strings", async () => {
      const mapping = path.join(dir, "bad.json");
      fs.writeFileSync(mapping, "[1, 2]");
      await expect(piiRestoreCommand({ mapping, text: "x" })).rejects.toThrow(ProcessExitError);
    });
  });
});
