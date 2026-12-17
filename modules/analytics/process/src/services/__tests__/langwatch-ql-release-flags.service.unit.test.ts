/**
 * @vitest-environment node
 * A LangWatchQL release flag is on for a run only when it is on for every project the run reads,
 * and off, with one warning, when the lookup throws or does not answer in time.
 * @see specs/lwql/dedup-floor.feature
 */
import type { FeatureFlagTarget } from "@langwatch/feature-flag-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LWQL_VIEW_CATALOG } from "../../rules/lwql-view-catalog.rules.ts";
import {
  LangWatchQLReleaseFlagsService,
  LWQL_KEYED_FLOOR_MORE_VIEWS_FLAG,
  type LangWatchQLReleaseFlag,
} from "../langwatch-ql-release-flags.service.ts";

const FLAG = LWQL_KEYED_FLOOR_MORE_VIEWS_FLAG;

const onFor = (on: string[]) =>
  LangWatchQLReleaseFlagsService.create({
    isEnabled: ({ projectId }) => Promise.resolve(on.includes(projectId)),
  });

describe("given a release flag lookup", () => {
  /** @scenario "release_lwql_keyed_floor_more_views follows every project a run reads" */
  it("is on when on for every project", async () => {
    expect(await onFor(["a", "b"]).isOnForEvery({ flag: FLAG, projectIds: ["a", "b"] })).toBe(true);
  });

  /** @scenario "release_lwql_keyed_floor_more_views follows every project a run reads" */
  it("is off when off for any project", async () => {
    expect(await onFor(["a"]).isOnForEvery({ flag: FLAG, projectIds: ["a", "b"] })).toBe(false);
  });

  /** @scenario "release_lwql_keyed_floor_more_views follows every project a run reads" */
  it("is off for no project", async () => {
    expect(await onFor(["a"]).isOnForEvery({ flag: FLAG, projectIds: [] })).toBe(false);
  });

  /** @scenario "release_lwql_keyed_floor_more_views follows every project a run reads" */
  it("is off with no lookup", async () => {
    const flags = LangWatchQLReleaseFlagsService.create({});

    expect(await flags.isOnForEvery({ flag: FLAG, projectIds: ["a"] })).toBe(false);
  });

  /** @scenario "A flag lookup that fails leaves the keyed floor off and warns once" */
  it("is off and warns once when the lookup throws for any project", async () => {
    const { logger, lines } = createTestLogger();
    const flags = LangWatchQLReleaseFlagsService.create({
      isEnabled: () => Promise.reject(new Error("flag store down")),
      logger,
    });

    expect(await flags.isOnForEvery({ flag: FLAG, projectIds: ["a", "b"] })).toBe(false);
    expect(lines.filter(({ level }) => level === logger.levels.values.warn)).toHaveLength(1);
    expect(lines.findLine("warn", "lookup failed; read as off")).toMatchObject({
      flag: FLAG,
      projectCount: 2,
    });
  });

  /** @scenario "A flag lookup that fails leaves the keyed floor off and warns once" */
  it("is off and warns once when the lookup does not answer within the timeout", async () => {
    const { logger, lines } = createTestLogger();
    const flags = LangWatchQLReleaseFlagsService.create({
      isEnabled: () => new Promise<boolean>(() => undefined),
      timeoutMs: 20,
      logger,
    });

    expect(await flags.isOnForEvery({ flag: FLAG, projectIds: ["a"] })).toBe(false);
    expect(lines.filter(({ level }) => level === logger.levels.values.warn)).toHaveLength(1);
    expect(lines.findLine("warn", "lookup timed out; read as off")).toMatchObject({
      flag: FLAG,
      timeoutMs: 20,
    });
  });

  describe("when the lookup never answers and no timeout is passed", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    /** @scenario "A flag lookup that fails leaves the keyed floor off and warns once" */
    it("is still pending at 999 ms and read as off at one second", async () => {
      vi.useFakeTimers();
      const { logger, lines } = createTestLogger();
      const flags = LangWatchQLReleaseFlagsService.create({
        isEnabled: () => new Promise<boolean>(() => undefined),
        logger,
      });
      let answer: boolean | undefined;
      void flags.isOnForEvery({ flag: FLAG, projectIds: ["a"] }).then((isOn) => {
        answer = isOn;
      });

      await vi.advanceTimersByTimeAsync(999);
      expect(answer).toBeUndefined();

      await vi.advanceTimersByTimeAsync(1);
      expect(answer).toBe(false);
      expect(lines.findLine("warn", "lookup timed out; read as off")).toMatchObject({
        timeoutMs: 1_000,
      });
    });
  });
});

describe("given a release flag rolled out to an organisation", () => {
  /** An in-memory flag store holding one organisation rule, and the project directory. */
  const lookup = LangWatchQLReleaseFlagsService.lookupOver({
    featureFlags: {
      isEnabled: async (_flag: string, target: FeatureFlagTarget) =>
        target.kind === "project" && target.organizationId === "org-on",
    },
    projects: {
      getOrganizationId: async (projectId: string) =>
        projectId === "in-org-on" ? "org-on" : "org-off",
    },
  });

  /** @scenario "A LangWatchQL release flag rolled out to an organisation is on for its projects" */
  it("is on for a project inside that organisation and off for one outside it", async () => {
    const flags = LangWatchQLReleaseFlagsService.create({ isEnabled: lookup });

    expect(await flags.isOnForEvery({ flag: FLAG, projectIds: ["in-org-on"] })).toBe(true);
    expect(await flags.isOnForEvery({ flag: FLAG, projectIds: ["in-org-off"] })).toBe(false);
  });
});

describe("given a run that reads keyed-floor views", () => {
  const flagsOn = (on: LangWatchQLReleaseFlag[]) => {
    const asked: LangWatchQLReleaseFlag[] = [];
    const flags = LangWatchQLReleaseFlagsService.create({
      isEnabled: ({ flag }) => {
        asked.push(flag);
        return Promise.resolve(on.includes(flag));
      },
    });
    const keyedFloor = (sql: string) =>
      flags.isKeyedFloorOn({ sql, views: LWQL_VIEW_CATALOG, projectIds: ["a"] });
    return { asked, keyedFloor };
  };

  /** @scenario "Only the keyed floors of evaluations, simulations and coding_sessions follow a release flag" */
  it("asks no flag for a traces read, whose keyed floor needs none", async () => {
    const { asked, keyedFloor } = flagsOn([LWQL_KEYED_FLOOR_MORE_VIEWS_FLAG]);

    expect([...(await keyedFloor("SELECT count() FROM traces"))]).toEqual([]);
    expect(asked).toEqual([]);
  });

  /** @scenario "Only the keyed floors of evaluations, simulations and coding_sessions follow a release flag" */
  it("asks only the more-views flag for an evaluations, simulations or coding_sessions read", async () => {
    const { asked, keyedFloor } = flagsOn([LWQL_KEYED_FLOOR_MORE_VIEWS_FLAG]);

    expect([...(await keyedFloor("SELECT count() FROM coding_sessions"))]).toEqual([
      LWQL_KEYED_FLOOR_MORE_VIEWS_FLAG,
    ]);
    expect(asked).toEqual([LWQL_KEYED_FLOOR_MORE_VIEWS_FLAG]);
  });

  /** @scenario "Only the keyed floors of evaluations, simulations and coding_sessions follow a release flag" */
  it("asks only the more-views flag for a read of traces and evaluations", async () => {
    const { asked, keyedFloor } = flagsOn([LWQL_KEYED_FLOOR_MORE_VIEWS_FLAG]);
    const on = await keyedFloor(
      "SELECT count() FROM traces AS t INNER JOIN evaluations AS e ON e.TraceId = t.TraceId",
    );

    expect([...on]).toEqual([LWQL_KEYED_FLOOR_MORE_VIEWS_FLAG]);
    expect(asked).toEqual([LWQL_KEYED_FLOOR_MORE_VIEWS_FLAG]);
  });

  /** @scenario "Only the keyed floors of evaluations, simulations and coding_sessions follow a release flag" */
  it("asks no flag for a read of no keyed-floor view", async () => {
    const { asked, keyedFloor } = flagsOn([LWQL_KEYED_FLOOR_MORE_VIEWS_FLAG]);

    expect([...(await keyedFloor("SELECT count() FROM spans"))]).toEqual([]);
    expect(asked).toEqual([]);
  });
});
