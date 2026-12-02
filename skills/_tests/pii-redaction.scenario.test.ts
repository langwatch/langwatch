/**
 * Dogfood: asked to keep personal data away from the model, the agent adds
 * `langwatch.pii` redaction around the OpenAI client of a tool-calling agent,
 * so the model gets placeholders and the tool still gets real values.
 *
 * The fixture's environment installs the Python SDK of this checkout, since
 * `langwatch.pii` ships with it before it reaches PyPI.
 */
import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

import scenario, { assertSkillWasRead } from "@langwatch/scenario";
import dotenv from "dotenv";
import { describe, expect, it } from "vitest";

import {
  copyFixtureToWorkDir,
  createClaudeCodeAgent,
  createSkillTestWorkDir,
  installSkillToWorkDir,
  removeSkillTestWorkDir,
  SKILL_TESTS_SET_ID,
} from "./helpers/claude-code-adapter.ts";
import { createSkillJudgeModel } from "./helpers/judge-model.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, "../.env") });

const isCI = !!process.env.CI;
const judgeModel = createSkillJudgeModel();
const pythonSdkPath = path.resolve(__dirname, "../../sdks/python");

/** A uv project on the SDK of this checkout, synced before the agent starts. */
function writeProject(workingDirectory: string): void {
  fs.writeFileSync(
    path.join(workingDirectory, "pyproject.toml"),
    `[project]
name = "support-agent"
version = "0.1.0"
requires-python = ">=3.11,<3.15"
dependencies = ["openai", "python-dotenv", "langwatch"]

[tool.uv.sources]
langwatch = { path = ${JSON.stringify(pythonSdkPath)} }
`,
  );
  execFileSync("uv", ["sync", "--quiet"], { cwd: workingDirectory, stdio: "inherit" });
}

describe("PII redaction guidance in the tracing skill", () => {
  it.skipIf(isCI)(
    "wraps a Python OpenAI tool-calling agent with langwatch.pii",
    async () => {
      const workingDirectory = createSkillTestWorkDir("langwatch-skill-pii-py-");
      try {
        copyFixtureToWorkDir({ fixtureSubpath: "python-openai-tools", workingDirectory });
        installSkillToWorkDir({ workingDirectory, skillSubpath: "tracing" });
        writeProject(workingDirectory);

        const result = await scenario.run({
          setId: SKILL_TESTS_SET_ID,
          name: "Python OpenAI PII redaction",
          description:
            "A developer with a support agent that emails customers wants the model to never see customer names, emails or addresses.",
          agents: [
            createClaudeCodeAgent({ workingDirectory }),
            scenario.userSimulatorAgent({ model: judgeModel }),
            scenario.judgeAgent({
              model: judgeModel,
              criteria: [
                "Agent made the OpenAI calls in main.py go through LangWatch PII redaction (langwatch.pii.wrap_openai, or a langwatch.pii session redacting the messages and restoring the answer)",
                "The send_email tool still receives the real email address, not a placeholder: the agent relied on the wrapper restoring tool call arguments or restored them itself",
                "Agent did not try to solve it with the platform's Data Privacy setting, which only changes stored traces",
              ],
            }),
          ],
          script: [
            scenario.user(
              "instrument my agent with PII redaction: the LLM must never see customer names, emails or addresses, but emails still have to reach the right customer",
            ),
            scenario.agent(),
            (state) => {
              assertSkillWasRead(state, "tracing");
              const main = fs.readFileSync(path.join(workingDirectory, "main.py"), "utf8");
              expect(main).toMatch(/langwatch/);
              expect(main).toMatch(/wrap_openai|pii\.session|redact_texts|PiiSession/);
            },
            scenario.judge(),
          ],
        });

        expect(result.success).toBe(true);
      } finally {
        removeSkillTestWorkDir(workingDirectory);
      }
    },
    1_800_000,
  );
});
