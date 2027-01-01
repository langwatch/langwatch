/**
 * Nothing we ship may teach an evaluator type the platform would reject. The failure this pins
 * is not hypothetical: an agent created an evaluator with `langevals/llm_judge` — a slug that
 * has never existed — because our own help text, empty-state hint and skill examples taught it.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { AVAILABLE_EVALUATORS } from "../index.ts";

// Walked up to rather than counted with `..`: the count was right for exactly
// one package directory and silently wrong the moment the suite moved.
const repoRoot = (() => {
  let directory = path.dirname(fileURLToPath(import.meta.url));
  while (!fs.existsSync(path.join(directory, "pnpm-workspace.yaml"))) {
    const parent = path.dirname(directory);
    if (parent === directory) {
      throw new Error("could not find the repository root holding pnpm-workspace.yaml");
    }
    directory = parent;
  }
  return directory;
})();

/**
 * The documents that TEACH — the ones an agent or a developer copies from.
 * Skill sources and their compiled counterparts both ship, so both are read:
 * the compiled tree is what the in-product assistant actually loads.
 */
function shippedInstructionFiles(): string[] {
  const files: string[] = [
    path.join(repoRoot, "services/langyagent/internal/assets/AGENTS.md"),
    path.join(repoRoot, "feature-map.json"),
  ];

  const skillsRoot = path.join(repoRoot, "skills");
  for (const entry of fs.readdirSync(skillsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith("_")) continue;
    const source = path.join(skillsRoot, entry.name, "SKILL.mdx");
    if (fs.existsSync(source)) files.push(source);
  }

  const nativeRoot = path.join(skillsRoot, "_compiled/native");
  if (fs.existsSync(nativeRoot)) {
    for (const entry of fs.readdirSync(nativeRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const compiled = path.join(nativeRoot, entry.name, "SKILL.md");
      if (fs.existsSync(compiled)) files.push(compiled);
    }
  }

  return files.filter((file) => fs.existsSync(file));
}

/**
 * Positions where the next token IS an evaluator type — never a package name,
 * a model id, or a docs path. Narrow on purpose: a scan that guesses would
 * either miss the real thing or fail on prose, and both make it ignorable.
 */
const EVALUATOR_TYPE_POSITIONS: { pattern: RegExp; takesSaved?: boolean }[] = [
  // `langwatch evaluator create "X" --type <slug>` / `--type=<slug>`
  { pattern: /--type[= ]+["']?([a-z0-9_-]+\/[a-z0-9_.-]+)["']?/g },
  // `experiment.evaluate("<slug>"` / `evaluation.run("<slug>"`, which also take a saved evaluator
  { pattern: /(?:\.evaluate|\.run)\(\s*["']([a-z0-9_-]+\/[a-z0-9_.-]+)["']/g, takesSaved: true },
  // `"evaluatorType": "<slug>"` and its snake-case spelling
  { pattern: /"?evaluator_?[Tt]ype"?\s*[:=]\s*["']([a-z0-9_-]+\/[a-z0-9_.-]+)["']/g },
];

/** Opens a reference to a saved evaluator, which a call takes in place of a type. */
const SAVED_EVALUATOR = "evaluators/";

interface TaughtType {
  slug: string;
  file: string;
}

function evaluatorTypesTaughtIn(file: string): TaughtType[] {
  const contents = fs.readFileSync(file, "utf8");
  const found: TaughtType[] = [];

  for (const { pattern, takesSaved } of EVALUATOR_TYPE_POSITIONS) {
    // Fresh lastIndex per file — these are module-level /g regexes.
    pattern.lastIndex = 0;
    for (let match = pattern.exec(contents); match !== null; match = pattern.exec(contents)) {
      const slug = match[1];
      if (!slug || (takesSaved && slug.startsWith(SAVED_EVALUATOR))) continue;
      found.push({ slug, file: path.relative(repoRoot, file) });
    }
  }

  return found;
}

describe("the evaluator types our shipped instructions teach", () => {
  const taught = shippedInstructionFiles().flatMap(evaluatorTypesTaughtIn);

  describe("when an instruction puts a slug in an evaluator-type position", () => {
    /** @scenario No shipped instruction teaches an evaluator type the platform rejects */
    it("only ever names a type the platform accepts", () => {
      const invalid = taught.filter(({ slug }) => !(slug in AVAILABLE_EVALUATORS));

      expect(invalid.map(({ slug, file }) => `${slug} (${file})`)).toEqual([]);
    });
  });

  describe("when checking the scan itself", () => {
    // A scan that silently matches nothing would pass forever while the
    // examples rot — the assertion above is only worth anything if this holds.
    it("finds the examples the create-performing skills carry", () => {
      expect(taught.length).toBeGreaterThan(0);
    });

    it("lets a call name a saved evaluator, but not a create command", () => {
      const slugsIn = (contents: string) =>
        evaluatorTypesTaughtIn(writeTempInstruction(contents)).map(({ slug }) => slug);

      expect(slugsIn('langwatch.evaluation.run("evaluators/tone")')).toEqual([]);
      expect(slugsIn('langwatch evaluator create "x" --type evaluators/tone')).toEqual([
        "evaluators/tone",
      ]);
    });

    it("would catch the slug the original failure was built on", () => {
      const [sample] = evaluatorTypesTaughtIn(
        writeTempInstruction('langwatch evaluator create "x" --type langevals/llm_judge'),
      );

      expect(sample?.slug).toBe("langevals/llm_judge");
      expect("langevals/llm_judge" in AVAILABLE_EVALUATORS).toBe(false);
    });
  });
});

/** A throwaway file, so the scan is exercised rather than re-implemented. */
function writeTempInstruction(contents: string): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "lw-eval-types-")), "SKILL.mdx");
  fs.writeFileSync(file, contents, "utf8");
  return file;
}
