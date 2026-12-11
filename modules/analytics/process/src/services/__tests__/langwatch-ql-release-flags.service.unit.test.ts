/**
 * @vitest-environment node
 * A LangWatchQL release flag is on for a run only when it is on for every project the run reads,
 * and off, with one warning, when the lookup throws or does not answer in time.
 * @see specs/lwql/dedup-floor.feature
 */
import type { FeatureFlagTarget } from "@langwatch/feature-flag-contract";
import type * as Observability from "@langwatch/observability";
import { describe, expect, it, vi } from "vitest";

import { lookupOver } from "../../rules/langwatch-ql-release-flags.rules.ts";
import { LangWatchQLReleaseFlagsService } from "../langwatch-ql-release-flags.service.ts";

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }));

vi.mock("@langwatch/observability", async (importActual) => ({
  ...(await importActual<typeof Observability>()),
  createLogger: () => ({ warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const FLAG = "release_lwql_keyed_floor";

describe("given a release flag lookup", () => {
  /** @scenario "The keyed floor follows release_lwql_keyed_floor for every project a run reads" */
  it("is on only when on for every project, and off for no project or no lookup", async () => {
    const onFor = (on: string[]) =>
      LangWatchQLReleaseFlagsService.create({
        isEnabled: ({ projectId }) => Promise.resolve(on.includes(projectId)),
      });

    expect(await onFor(["a", "b"]).isOnForEvery({ flag: FLAG, projectIds: ["a", "b"] })).toBe(true);
    expect(await onFor(["a"]).isOnForEvery({ flag: FLAG, projectIds: ["a", "b"] })).toBe(false);
    expect(await onFor(["a"]).isOnForEvery({ flag: FLAG, projectIds: [] })).toBe(false);
    expect(
      await LangWatchQLReleaseFlagsService.create({}).isOnForEvery({
        flag: FLAG,
        projectIds: ["a"],
      }),
    ).toBe(false);
  });

  /** @scenario "A flag lookup that fails leaves the keyed floor off and warns once" */
  it("is off and warns once when the lookup throws for any project", async () => {
    warn.mockClear();
    const flags = LangWatchQLReleaseFlagsService.create({
      isEnabled: () => Promise.reject(new Error("flag store down")),
    });

    expect(await flags.isOnForEvery({ flag: FLAG, projectIds: ["a", "b"] })).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  /** @scenario "A flag lookup that fails leaves the keyed floor off and warns once" */
  it("is off and warns once when the lookup does not answer within the timeout", async () => {
    warn.mockClear();
    const flags = LangWatchQLReleaseFlagsService.create({
      isEnabled: () => new Promise<boolean>(() => undefined),
      timeoutMs: 20,
    });

    expect(await flags.isOnForEvery({ flag: FLAG, projectIds: ["a"] })).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  /** @scenario "A flag lookup that fails leaves the keyed floor off and warns once" */
  it("gives up after one second by default", () => {
    expect(LangWatchQLReleaseFlagsService.DEFAULT_TIMEOUT_MS).toBe(1_000);
  });
});

describe("given a release flag rolled out to an organisation", () => {
  /** An in-memory flag store holding one organisation rule, and the project directory. */
  const lookup = lookupOver({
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
