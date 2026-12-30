/**
 * A held declaration is claimed by its call's hook or taken by the fallback, and exactly one
 * of the two gets it, however their steps interleave.
 * @see specs/ai-governance/cli-wrappers/session-context-declare.feature
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  type PendingDeclaration,
  claimPendingDeclaration,
  takePendingDeclaration,
  writePendingDeclaration,
} from "../pending-declarations";

const SESSION_ID = "session-1";
const REF = "0123456789abcdef";

const declaration: PendingDeclaration = {
  agent: "claude_code",
  sessionId: SESSION_ID,
  fingerprint: "fp",
  declared: "github.com/acme/widgets@main",
  context: { branch: "main" },
  timeUnixNano: "1000000000",
  trace: null,
  title: null,
  name: null,
  target: { endpoint: "http://collector.test/v1/logs", headers: {}, source: "environment" },
};

let stateDir: string;
const pendingFile = () => path.join(stateDir, "pending-declarations", SESSION_ID, `${REF}.json`);

beforeEach(() => {
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "lw-pending-"));
  writePendingDeclaration({ stateDir, ref: REF, declaration });
});

afterEach(() => {
  fs.rmSync(stateDir, { recursive: true, force: true });
});

describe("a held declaration the hook and the fallback both reach", () => {
  /** @scenario "A declaration the hook and the settle wait both reach posts once" */
  it("is not claimed while the fallback is taking it", () => {
    fs.mkdirSync(`${pendingFile()}.lock`);

    expect(
      claimPendingDeclaration({ stateDir, sessionId: SESSION_ID, ref: REF, subagentId: "a" }),
    ).toBeNull();
    expect(JSON.parse(fs.readFileSync(pendingFile(), "utf8")).subagentId).toBeUndefined();
  });

  /** @scenario "A declaration the hook and the settle wait both reach posts once" */
  it("is not recreated by a claim once the fallback took it", () => {
    expect(takePendingDeclaration({ stateDir, sessionId: SESSION_ID, ref: REF })).not.toBeNull();

    expect(
      claimPendingDeclaration({ stateDir, sessionId: SESSION_ID, ref: REF, subagentId: "a" }),
    ).toBeNull();
    expect(fs.existsSync(pendingFile())).toBe(false);
  });

  /** @scenario "A declaration the hook and the settle wait both reach posts once" */
  it("is still claimed past a lock its holder left behind", () => {
    const lock = `${pendingFile()}.lock`;
    fs.mkdirSync(lock);
    const longAgo = new Date(Date.now() - 10 * 60 * 1_000);
    fs.utimesSync(lock, longAgo, longAgo);

    expect(
      claimPendingDeclaration({ stateDir, sessionId: SESSION_ID, ref: REF, subagentId: "a" })
        ?.subagentId,
    ).toBe("a");
    expect(fs.existsSync(lock)).toBe(false);
  });
});
