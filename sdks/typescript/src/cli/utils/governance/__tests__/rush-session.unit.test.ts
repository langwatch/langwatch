/**
 * Reading the rush session a hook runs in from rush's own session config.
 * Feature: specs/ai-governance/cli-wrappers/session-context-hook.feature
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { defaultRushHome, readRushSession } from "../rush-session";

const SESSION = "0199a1f4-2c5e-7a10-9f61-2d7f0a3b5c11";
const PARENT = "7e4be06f-063c-4e16-bf28-112cc2734b3e";
let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "lw-rush-"));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

const plant = (rushId: string, contents: string): void => {
  mkdirSync(join(home, "sessions", rushId), { recursive: true });
  writeFileSync(join(home, "sessions", rushId, "config.json"), contents);
};

describe("defaultRushHome()", () => {
  it("answers RUSH_HOME when set, else ~/.config/rush", () => {
    expect(defaultRushHome({ RUSH_HOME: " /srv/rush " })).toBe("/srv/rush");
    expect(defaultRushHome({ RUSH_HOME: "  " })).toBe(join(homedir(), ".config", "rush"));
    expect(defaultRushHome({})).toBe(join(homedir(), ".config", "rush"));
  });
});

describe("readRushSession()", () => {
  describe("given the rush home from the environment", () => {
    it("reads the session under RUSH_HOME", () => {
      plant("0199a1f4", JSON.stringify({ sessionId: SESSION, name: "Review" }));

      expect(
        readRushSession({ sessionId: SESSION, env: { RUSH_SESSION: "0199a1f4", RUSH_HOME: home } }),
      ).toEqual({ name: "Review", spawnedBy: null });
    });
  });

  describe("given nothing usable", () => {
    it("answers null with no RUSH_SESSION, a missing config, torn JSON or a non-object", () => {
      plant("aaaa0001", "{ torn");
      plant("aaaa0002", "[1, 2]");
      const read = (rushId?: string) =>
        readRushSession({ sessionId: SESSION, env: rushId ? { RUSH_SESSION: rushId } : {}, home });

      expect(read()).toBeNull();
      expect(read("bbbb0000")).toBeNull();
      expect(read("aaaa0001")).toBeNull();
      expect(read("aaaa0002")).toBeNull();
    });

    it("never reads outside the sessions folder for an id that is not rush's", () => {
      expect(
        readRushSession({ sessionId: SESSION, env: { RUSH_SESSION: "../../etc" }, home }),
      ).toBeNull();
    });
  });

  describe("given a spawned session", () => {
    it("links the parent's agent session, or nothing when the parent is unreadable", () => {
      plant(
        "0199a1f4",
        JSON.stringify({ sessionId: SESSION, name: "Child", meta: { spawnedBy: "7e4be06f" } }),
      );
      const read = () =>
        readRushSession({ sessionId: SESSION, env: { RUSH_SESSION: "0199a1f4" }, home });

      expect(read()).toEqual({ name: "Child", spawnedBy: null });

      plant("7e4be06f", JSON.stringify({ sessionId: PARENT, name: "Parent" }));
      expect(read()).toEqual({ name: "Child", spawnedBy: PARENT });
    });
  });
});
