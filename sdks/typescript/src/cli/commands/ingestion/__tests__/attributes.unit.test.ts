/**
 * `langwatch ingest attributes`: a tool declares the attributes of the turns
 * that follow, for a hand-over that is not a prompt.
 * Feature: specs/ai-governance/cli-wrappers/session-attributes.feature
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { attributesCommand } from "../attributes";

const ENDPOINT = "http://app.example.com/api/otel";
const NOW = 1_700_000_000_000;

interface Posted {
  url: string;
  body: {
    resourceLogs: {
      scopeLogs: {
        logRecords: {
          timeUnixNano: string;
          attributes: { key: string; value: { stringValue: string } }[];
        }[];
      }[];
    }[];
  };
}

let stateDir = "";
let posted: Posted[] = [];
let lines: string[] = [];

const collector = (status = 200): typeof fetch =>
  ((url: string, init: { body: string }) => {
    posted.push({ url, body: JSON.parse(init.body) as Posted["body"] });
    return Promise.resolve(new Response("{}", { status }));
  }) as unknown as typeof fetch;

const attributesOf = (request: Posted) =>
  Object.fromEntries(
    request.body.resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!.attributes.map((a) => [
      a.key,
      a.value.stringValue,
    ]),
  );

const run = (options: Parameters<typeof attributesCommand>[0] = {}) =>
  attributesCommand({
    env: {
      OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT,
      CLAUDECODE: "1",
      CLAUDE_CODE_SESSION_ID: "claude-session",
    },
    fetchImpl: collector(),
    now: () => NOW,
    stateDir,
    readCliConfig: () => ({}),
    writeLine: (line) => lines.push(line),
    ...options,
  });

beforeEach(() => {
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "lw-attributes-"));
  posted = [];
  lines = [];
});

afterEach(() => {
  fs.rmSync(stateDir, { recursive: true, force: true });
});

describe("langwatch ingest attributes", () => {
  /** @scenario "A tool declares attributes for a hand-over that is not a prompt" */
  it("posts the set for the claude session it runs in", async () => {
    await run({ pairs: ["laze.channel=general", "laze.thread=msg_1"] });

    expect(posted).toHaveLength(1);
    expect(posted[0]!.url).toBe(`${ENDPOINT}/v1/logs`);
    const attributes = attributesOf(posted[0]!);
    expect(attributes["session.id"]).toBe("claude-session");
    expect(attributes["coding_agent.name"]).toBe("claude_code");
    expect(JSON.parse(attributes["langwatch.session.attributes"]!)).toEqual({
      "laze.channel": "general",
      "laze.thread": "msg_1",
    });
    expect(lines[0]).toMatch(/^Declared /);
  });

  it("declares for an explicit session id as a claude session", async () => {
    await run({
      pairs: ["laze.channel=general"],
      sessionId: "other-session",
      env: { OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT },
    });

    expect(attributesOf(posted[0]!)["session.id"]).toBe("other-session");
  });

  it("clears the set with --clear once something was declared", async () => {
    await run({ pairs: ["laze.channel=general"] });
    await run({ clear: true });

    expect(posted).toHaveLength(2);
    expect(attributesOf(posted[1]!)["langwatch.session.attributes"]).toBe("{}");
  });

  it("sends --clear even when this machine has no record of the session", async () => {
    await run({ clear: true });

    expect(posted).toHaveLength(1);
    expect(attributesOf(posted[0]!)["langwatch.session.attributes"]).toBe("{}");
  });

  it("skips a repeated set, and declares it again to another project", async () => {
    await run({ pairs: ["laze.channel=general"] });
    await run({ pairs: ["laze.channel=general"] });
    expect(posted).toHaveLength(1);
    expect(lines.at(-1)).toMatch(/^Already declared /);

    await run({
      pairs: ["laze.channel=general"],
      env: {
        OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT,
        OTEL_EXPORTER_OTLP_HEADERS: "Authorization=Bearer other-project-key",
        CLAUDECODE: "1",
        CLAUDE_CODE_SESSION_ID: "claude-session",
      },
    });
    expect(posted).toHaveLength(2);
  });

  it("puts a later turn's set back after an older turn declares late", async () => {
    await run({ pairs: ["laze.channel=general"], now: () => NOW });
    // Two later turns find the same set and skip it.
    await run({ pairs: ["laze.channel=general"], now: () => NOW + 20 });
    await run({ pairs: ["laze.channel=general"], now: () => NOW + 30 });
    // An older turn, started in between, declares last.
    await run({ pairs: ["laze.channel=deploys"], now: () => NOW + 10 });

    expect(posted).toHaveLength(3);
    const [late, restored] = posted.slice(1).map((request) => ({
      at: request.body.resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!.timeUnixNano,
      set: attributesOf(request)["langwatch.session.attributes"],
    }));
    expect(late).toEqual({ at: `${NOW + 10}000000`, set: '{"laze.channel":"deploys"}' });
    // From the first turn that held it, not the last.
    expect(restored).toEqual({ at: `${NOW + 20}000000`, set: '{"laze.channel":"general"}' });
  });

  it("restores from the first later turn however many followed", async () => {
    await run({ pairs: ["laze.channel=general"], now: () => NOW });
    for (let turn = 1; turn <= 12; turn += 1) {
      await run({ pairs: ["laze.channel=general"], now: () => NOW + 100 * turn });
    }
    await run({ pairs: ["laze.channel=deploys"], now: () => NOW + 50 });

    const restored = posted.at(-1)!;
    expect(restored.body.resourceLogs[0]!.scopeLogs[0]!.logRecords[0]!.timeUnixNano).toBe(
      `${NOW + 100}000000`,
    );
  });

  describe("given another run holding the session's lock past the wait", () => {
    const holdLock = () => {
      const state = fs
        .readdirSync(stateDir, { recursive: true })
        .map(String)
        .find((name) => name.endsWith(".json"))!;
      fs.writeFileSync(path.join(stateDir, `${state}.lock`), "");
    };
    const waitOut = async (work: Promise<void>) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "Date"], shouldAdvanceTime: true });
      try {
        await vi.advanceTimersByTimeAsync(6_000);
        await work;
      } finally {
        vi.useRealTimers();
      }
    };

    it("posts an unchanged set too, since the record may be mid-update", async () => {
      await run({ pairs: ["laze.channel=general"] });
      holdLock();

      await waitOut(run({ pairs: ["laze.channel=general"], now: () => NOW + 20 }));

      expect(posted).toHaveLength(2);
      expect(attributesOf(posted[1]!)["langwatch.session.attributes"]).toBe(
        '{"laze.channel":"general"}',
      );
    });

    it("makes the next run declare even a set the record already holds", async () => {
      await run({ pairs: ["laze.channel=general"] });
      holdLock();

      await waitOut(run({ pairs: ["laze.channel=deploys"], now: () => NOW + 20 }));
      fs.rmSync(
        path.join(
          stateDir,
          fs
            .readdirSync(stateDir, { recursive: true })
            .map(String)
            .find((name) => name.endsWith(".lock"))!,
        ),
      );
      await run({ pairs: ["laze.channel=general"], now: () => NOW + 30 });

      // The record still says general, but the server last heard deploys.
      expect(posted).toHaveLength(3);
      expect(attributesOf(posted[2]!)["langwatch.session.attributes"]).toBe(
        '{"laze.channel":"general"}',
      );
      await run({ pairs: ["laze.channel=general"], now: () => NOW + 40 });
      expect(posted).toHaveLength(3);
    });
  });

  it("says what it left out and posts nothing when nothing is left", async () => {
    await run({ pairs: ["channel=general", "langwatch.session.name=x"] });

    expect(posted).toEqual([]);
    expect(lines.join("\n")).toContain("Left out channel, langwatch.session.name");
    expect(lines.at(-1)).toBe("Nothing to declare. Pass key=value pairs, or --clear.");
  });

  it("reports a collector that refused the declaration", async () => {
    await run({ pairs: ["laze.channel=general"], fetchImpl: collector(500) });

    expect(lines.at(-1)).toMatch(/^LangWatch did not accept /);
  });
});
