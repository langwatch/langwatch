/** The conversation every loop suite holds: Langy, a simulated user, a judge and question cards. */

import { openai } from "@ai-sdk/openai";
import * as scenario from "@langwatch/scenario";

import type { LangyAdapter } from "./langy-agent";
import { type QuestionAnswerPicker, watchLangyConversation } from "./local-control-fixture";
import { answerAsWebshopFounder, replyUnlessClicked, type ScriptStep } from "./optimization-user";
import { runScenarioAndLog } from "./scenario-logger";

const model = openai(process.env.LANGY_SCENARIO_MODEL ?? "gpt-6-luna");

export async function runOptimizeScenario({
  langy,
  name,
  description,
  slug,
  script,
  criteria,
  answerQuestion = answerAsWebshopFounder,
}: {
  langy: LangyAdapter;
  name: string;
  description: string;
  slug: string | undefined;
  /** A `reply` is typed only when Langy's question was not already answered on its card. */
  script: (ScriptStep | { reply: string })[];
  criteria: string[];
  answerQuestion?: QuestionAnswerPicker;
}) {
  const watcher = watchLangyConversation({ adapter: langy, answerQuestion });
  try {
    return await runScenarioAndLog({
      config: {
        name,
        description: slug ? `${description} The experiment's slug is "${slug}".` : description,
        agents: [
          langy,
          scenario.userSimulatorAgent({ model }),
          scenario.judgeAgent({ model, criteria }),
        ],
        script: script.map((step) =>
          "reply" in step ? replyUnlessClicked({ langy, watcher, text: step.reply }) : step,
        ),
      },
    });
  } finally {
    watcher.stop();
  }
}
