import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../utils/apiKey", () => ({
  resolveCredentials: vi.fn(async () => ({
    apiKey: "test-key",
    source: "env",
    endpoint: "https://app.langwatch.test",
    projectId: "proj_123",
  })),
}));

import { piiRedactCommand } from "../redact";
import { piiRestoreCommand } from "../restore";

class ProcessExitError extends Error {
  constructor(public code: number) {
    super(`process.exit(${code})`);
  }
}

describe("langwatch pii", () => {
  let dir: string;
  let mockFetch: ReturnType<typeof vi.fn>;
  let stdout: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "lw-pii-"));
    mockFetch = vi.fn();
    global.fetch = mockFetch as unknown as typeof fetch;
    stdout = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: any) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(process, "exit").mockImplementation((code) => {
      throw new ProcessExitError(code as number);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("redacts stdin, reads an older plain mapping file and writes the mappingId with the full mapping", async () => {
    const mappingIn = path.join(dir, "in.json");
    const mappingOut = path.join(dir, "out.json");
    fs.writeFileSync(mappingIn, JSON.stringify({ "[NAME_1]": "Alice Smith" }));
    mockFetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          texts: ["[NAME_1] met [NAME_2]"],
          mapping: { "[NAME_1]": "Alice Smith", "[NAME_2]": "Bob Jones" },
          mappingId: "pii_map_1",
          entities: [{ placeholder: "[NAME_2]", type: "NAME", index: 0, start: 12, end: 20 }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const result = await piiRedactCommand(
      { mapping: mappingIn, mappingOut, level: "essential" },
      { readInput: async () => "Alice Smith met Bob Jones" },
    );

    const [url, init] = mockFetch.mock.calls[0]!;
    expect(String(url)).toBe("https://app.langwatch.test/api/v1/pii/redact");
    expect(JSON.parse(init.body)).toEqual({
      texts: ["Alice Smith met Bob Jones"],
      level: "essential",
      mapping: { "[NAME_1]": "Alice Smith" },
    });
    expect(JSON.parse(fs.readFileSync(mappingOut, "utf8"))).toEqual({
      mappingId: "pii_map_1",
      mapping: { "[NAME_1]": "Alice Smith", "[NAME_2]": "Bob Jones" },
    });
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

  it("sends the mappingId from a mapping file back, so numbering and id carry across calls", async () => {
    const mappingFile = path.join(dir, "turn.json");
    fs.writeFileSync(
      mappingFile,
      JSON.stringify({ mappingId: "pii_map_1", mapping: { "[NAME_1]": "Alice Smith" } }),
    );
    mockFetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          texts: ["[NAME_1] called [NAME_2]"],
          mapping: { "[NAME_1]": "Alice Smith", "[NAME_2]": "Bob Jones" },
          mappingId: "pii_map_1",
          entities: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    await piiRedactCommand({
      text: "Alice Smith called Bob Jones",
      mapping: mappingFile,
      mappingOut: mappingFile,
    });

    expect(JSON.parse(mockFetch.mock.calls[0]![1].body)).toEqual({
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

  it("refuses an answer under another mappingId", async () => {
    const mappingFile = path.join(dir, "turn.json");
    fs.writeFileSync(mappingFile, JSON.stringify({ mappingId: "pii_map_1", mapping: {} }));
    mockFetch.mockResolvedValue(
      new Response(
        JSON.stringify({ texts: ["x"], mapping: {}, mappingId: "pii_map_2", entities: [] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    await expect(piiRedactCommand({ text: "x", mapping: mappingFile })).rejects.toThrow(
      ProcessExitError,
    );
  });

  it("refuses an unknown level before calling the platform", async () => {
    await expect(piiRedactCommand({ text: "x", level: "max" })).rejects.toThrow(ProcessExitError);
    expect(mockFetch).not.toHaveBeenCalled();
  });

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
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("restores with a mapping file that carries a mappingId, checking --mapping-id", async () => {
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
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("refuses a mapping file that is not an object of strings", async () => {
    const mapping = path.join(dir, "bad.json");
    fs.writeFileSync(mapping, "[1, 2]");
    await expect(piiRestoreCommand({ mapping, text: "x" })).rejects.toThrow(ProcessExitError);
  });
});
