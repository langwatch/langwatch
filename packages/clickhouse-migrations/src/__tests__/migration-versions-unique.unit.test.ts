/**
 * Goose panics ("duplicate version N detected") when two migration files share a version.
 *
 * @see ../../specs/migration-versions-unique.feature
 */
import { readdirSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const migrationDir = resolve(import.meta.dirname, "../../migrations");

describe("ClickHouse migration versions", () => {
  /** @scenario "Two migration files never share a version" */
  it("never shares a version between two migration files", () => {
    const filesByVersion = new Map<number, string[]>();
    for (const file of readdirSync(migrationDir).filter((name) => name.endsWith(".sql"))) {
      const version = Number(file.split("_")[0]);
      filesByVersion.set(version, [...(filesByVersion.get(version) ?? []), file]);
    }

    const clashes = [...filesByVersion.values()].filter((files) => files.length > 1);

    expect(
      clashes,
      `Duplicate migration versions: ${clashes.map((f) => f.join(" vs ")).join("; ")}`,
    ).toEqual([]);
  });
});
