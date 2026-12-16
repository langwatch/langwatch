import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { lintServiceCeilings, lintServiceCeilingsFile } from "../src/index.ts";
import { snapshotOf } from "./workspace.ts";

const root = resolve(import.meta.dirname, "../../..");
const apiKeyService = "modules/api-key/process/src/services/api-key.service.ts";

describe("service ceilings", () => {
  /** @scenario "Strict services, ports, and contract builds remain mechanically bounded" */
  it("keeps the api-key service below the measured default ceiling", () => {
    expect(lintServiceCeilingsFile(root, apiKeyService)).toEqual([]);
  });

  it("keeps the api-key service free of discrete structural violations", () => {
    expect(() =>
      execFileSync("pnpm", ["exec", "oxlint", "--config", ".oxlintrc.jsonc", apiKeyService], {
        cwd: root,
        stdio: "pipe",
      }),
    ).not.toThrow();
  }, 60_000);

  /** @scenario "A ratchet whose inventory reached zero becomes a plain refusal" */
  it("refuses an over-ceiling service with no per-file inventory left to raise it", () => {
    const fixtureRoot = mkdtempSync(join(tmpdir(), "service-ceilings-file-"));
    const service = join(fixtureRoot, "modules/example/process/src/services/example.service.ts");
    mkdirSync(join(fixtureRoot, "modules/example/process/src/services"), {
      recursive: true,
    });
    writeFileSync(service, `${"\n".repeat(500)}export class ExampleService {}\n`);

    expect(lintServiceCeilingsFile(fixtureRoot, service)).toMatchObject([
      { policy: "service-ceilings" },
    ]);

    writeFileSync(service, "export class ExampleService {}\n");

    expect(lintServiceCeilingsFile(fixtureRoot, service)).toEqual([]);
  });

  describe("when a framework package opts into the feature layout", () => {
    /** @scenario "An opted-in framework package's services are held to the same ceiling" */
    it("measures its services and leaves a framework package that has not opted in alone", () => {
      const fixtureRoot = mkdtempSync(join(tmpdir(), "service-ceilings-framework-"));
      const packages = [
        { name: "opted-in", layout: "features" },
        { name: "plain", layout: undefined },
      ];
      for (const { name, layout } of packages) {
        const services = join(fixtureRoot, `packages/${name}/src/features/claim/services`);
        mkdirSync(services, { recursive: true });
        writeFileSync(
          join(fixtureRoot, `packages/${name}/package.json`),
          JSON.stringify({ name: `@langwatch/${name}`, langwatch: { group: "framework", layout } }),
        );
        writeFileSync(
          join(services, "claimed-job.service.ts"),
          `${"\n".repeat(500)}export class ClaimedJobService {}\n`,
        );
      }

      const findings = lintServiceCeilings(snapshotOf({ root: fixtureRoot }));

      expect(findings.map((finding) => relative(fixtureRoot, finding.file))).toEqual([
        "packages/opted-in/src/features/claim/services/claimed-job.service.ts",
      ]);
    });
  });
});
