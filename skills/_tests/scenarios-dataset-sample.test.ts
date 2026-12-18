import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

import { describe, expect, it } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const skillsRoot = path.resolve(__dirname, "..");

const fromDatasetParagraph = (relativePath: string): string => {
  const source = fs.readFileSync(path.join(skillsRoot, relativePath), "utf8");
  const paragraph = source.split("\n").find((line) => line.startsWith("**From a dataset.**"));
  if (!paragraph) throw new Error(`${relativePath} has no "From a dataset" paragraph`);
  return paragraph;
};

describe("the scenarios skill reading a dataset", () => {
  /** @scenario Langy reads one page of the dataset's rows, never the whole dataset */
  it.each(["scenarios/SKILL.mdx", "_compiled/native/scenarios/SKILL.md"])(
    "%s samples one bounded page of rows",
    (relativePath) => {
      const paragraph = fromDatasetParagraph(relativePath);

      expect(paragraph).toMatch(
        /langwatch dataset records list <idOrSlug> --limit \d+ --format json/,
      );
      expect(paragraph).not.toContain("langwatch dataset get");
    },
  );
});
