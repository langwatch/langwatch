import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

import { describe, expect, it } from "vitest";

import { compile } from "../_compiler/compile.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const skillsRoot = path.resolve(__dirname, "..");
const readSkill = (name: string) =>
  fs.readFileSync(path.join(skillsRoot, name, "SKILL.mdx"), "utf8");

describe("evaluation skill boundaries", () => {
  /** @scenario Use the experiments skill for batch testing */
  it("keeps experiments focused on batch testing", () => {
    const source = readSkill("experiments");

    expect(source).toContain("langwatch.experiments.init");
    expect(source).toContain("npx skills@1.5.19 add langwatch/skills/online-evaluations");
    expect(source).not.toContain("langwatch monitor create <name>");
    expect(source).not.toContain("as_guardrail=True");
  });

  /** @scenario Give a reason for every evaluator an experiment uses */
  it("asks for a one-line reason per evaluator and keeps single calls on experiments", () => {
    const source = readSkill("experiments");

    expect(source).toMatch(
      /For either kind of request, tell the user in one line why each evaluator/,
    );
    expect(source).toMatch(/single input and output[^.\n]*experiment[^.\n]*not a scenario/i);
  });

  /** @scenario Record each evaluator result once */
  it("says evaluate already records the result, so it is not logged again", () => {
    const source = readSkill("experiments");

    expect(source).toMatch(/`experiment\.evaluate` runs the evaluator and records its result/);
    expect(source).toMatch(/Do not follow `experiment\.evaluate` with `experiment\.log`/);

    const loops = source.match(/```(?:python|typescript)\n[\s\S]*?```/g) ?? [];
    const evaluateLoops = loops.filter((loop) => loop.includes("experiment.evaluate("));
    expect(evaluateLoops.length).toBeGreaterThan(0);
    for (const loop of evaluateLoops) {
      expect(loop.match(/experiment\.evaluate\(/g)).toHaveLength(1);
      expect(loop).not.toMatch(/experiment\.log\(/);
    }
  });

  /** @scenario Use the online evaluations skill for production monitoring and enforcement */
  it("keeps online evaluations focused on production traffic", () => {
    const source = readSkill("online-evaluations");

    expect(source).toContain("langwatch monitor create --help");
    expect(source).toContain("as_guardrail=True");
    expect(source).toContain("npx skills@1.5.19 add langwatch/skills/experiments");
    expect(source).not.toContain("langwatch.experiments.init");
  });

  /** @scenario Copy a judge example that names a model that still answers */
  it("names no model OpenAI shuts down by 14 January 2027 in a judge example", () => {
    const page = path.resolve(skillsRoot, "../docs/evaluations/online-evaluation/cli-and-mcp.mdx");

    for (const source of [readSkill("online-evaluations"), fs.readFileSync(page, "utf8")]) {
      expect(source).toMatch(/"model":"[^"]+"/);
      expect(source).not.toMatch(
        /\b(?:gpt-5(?:-mini|-nano)?|o3|gpt-4o(?:-mini)?|gpt-4\.1(?:-mini|-nano)?)(?![\w.-])/,
      );
    }
  });

  /** @scenario Route legacy evaluation skill requests without mixing workflows */
  it("keeps the legacy evaluations skill as a small router", () => {
    const source = readSkill("evaluations");

    // Content quality (ask-first on ambiguity, validation self-recovery) is
    // covered by the dogfood scenarios, not by echoing prose back here.
    expect(source.length).toBeLessThan(3_000);
    expect(source).toContain("langwatch/skills/experiments");
    expect(source).toContain("langwatch/skills/online-evaluations");
    expect(source).not.toContain("langwatch.experiments.init");
    expect(source).not.toContain("langwatch monitor create");
  });

  /** @scenario An ambiguous evaluation request is asked with the question tool */
  it("asks the experiment-vs-evaluator question with the question tool", () => {
    const source = readSkill("evaluations");

    // The question tool is the one way to put a user-owned decision to the
    // user in Langy, and "which of these gets tested" is exactly that
    // decision. A choices fence no longer renders, and prose would ask the
    // agent to break its own rule.
    expect(source).toContain("`question` tool");
    expect(source).not.toContain('"kind": "choices"');
    expect(source).not.toContain("Send the question as a single line of prose");
  });

  it("organizes the dogfood scenarios into focused files", () => {
    const scenarioFiles = fs
      .readdirSync(__dirname)
      .filter((file) => file.endsWith(".scenario.test.ts"));

    expect(scenarioFiles.filter((file) => file.startsWith("experiments-"))).toHaveLength(5);
    expect(scenarioFiles).toContain("online-evaluations.scenario.test.ts");
  });

  it("keeps both focused evaluation workflows in the full level-up skill", () => {
    const compiled = compile({ skills: ["level-up"], mode: "docs" });

    expect(compiled).toContain("# Run Experiments for Your Agent");
    expect(compiled).toContain("# Set Up Online Evaluations and Guardrails");
  });
});
