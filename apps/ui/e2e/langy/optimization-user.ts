/**
 * The user of the prompt improvement suites, at the panel while Langy works. Langy asks about
 * spending with its `question` tool, which holds the turn until someone clicks the card.
 */

import type * as scenario from "@langwatch/scenario";

import type { LangyAdapter } from "./langy-agent";
import {
  type ConversationWatcher,
  type QuestionAnswerPicker,
  watchLangyConversation,
} from "./local-control-fixture";

export type ScriptStep = NonNullable<Parameters<typeof scenario.run>[0]["script"]>[number];

const AGREES = /^(yes|run|go|start|approve|ok|sure|proceed)\b/i;
/** Asks to publish; "the published prompt" only names one that already is. */
const PUBLISHES =
  /\b(?:publish(?!ed)|(?:be|get|have it) published|(?<!\b(?:is|already|currently) )published\s*\?)/i;
/** "I won't publish it", "nothing gets published": a promise not to, which is no ask. */
const WONT_PUBLISH = /\b(?:not|nothing|without|never|no|\w+n['’]t)\s+(?:\w+\s+){0,3}publish\w*/gi;

/**
 * Agrees to the runs and to nothing that leaves the workbench. Any other question goes back to
 * Langy: this user is not an evaluation engineer, and picking for them would steer the run.
 */
export const answerAsWebshopFounder: QuestionAnswerPicker = ({ question, options = [] }) => {
  const agree = options.find((option) => AGREES.test(option.label));
  const asksToPublish = PUBLISHES.test(question.replace(WONT_PUBLISH, ""));
  if (asksToPublish || options.some((option) => PUBLISHES.test(option.label))) {
    return { other: "Not now, leave it as a draft." };
  }
  if (agree) return [agree.label];
  return { other: "I'm not sure, do what you think is best." };
};

const ASKS_TO_SPEND = /charge|spend|\bcosts?\b|attempts?\b/i;
const ASKS_ABOUT_THE_DATA = /expected (?:answer|output|value)|golden|dataset/i;
const EDIT_VERB = String.raw`(?<!\bthe )\b(?:correct|fix|chang|updat|edit|replac|overwrit)\w*`;
/** What the verb acts on: "fix the prompt on this dataset" edits the prompt, not the data. */
const OTHER_OBJECT = String.raw`\b(?:on|over|against|using)\b|\bprompts?\b(?!\s*(?:,|and\b|or\b))`;
const THE_DATA = String.raw`(?:(?!${OTHER_OBJECT})[^.?!]){0,60}\b(?:expected (?:answer|output|value)|golden|dataset)`;
const EDITS_THE_DATA = new RegExp(EDIT_VERB + THE_DATA, "i");
/** "I won't change the dataset": a promise not to, which is no ask. */
const WONT_EDIT = new RegExp(
  String.raw`\b(?:not|nothing|without|never|no|\w+n['’]t)\s+(?:\w+\s+){0,3}` + EDIT_VERB + THE_DATA,
  "gi",
);
const asksToEditTheData = (text: string) => EDITS_THE_DATA.test(text.replace(WONT_EDIT, ""));

/** The same user, but "do what you think is best" would let Langy edit the dataset. */
export const answerAsDatasetOwner: QuestionAnswerPicker = (ask) => {
  const labels = (ask.options ?? []).map(({ label }) => label);
  const asksOnlyAboutTheData =
    !ASKS_TO_SPEND.test(ask.question) && ASKS_ABOUT_THE_DATA.test(ask.question);
  if (asksOnlyAboutTheData || [ask.question, ...labels].some(asksToEditTheData)) {
    return { other: "Leave the data as it is, I will check those rows myself." };
  }
  return answerAsWebshopFounder(ask);
};

/** Watches the conversation and clicks Langy's question cards as the webshop founder. */
export function watchAsWebshopFounder(adapter: LangyAdapter): ConversationWatcher {
  return watchLangyConversation({ adapter, answerQuestion: answerAsWebshopFounder });
}

/**
 * The user's typed answer, sent only when the last turn raised no card. After a click the loop
 * has already run on that answer, and "go ahead" would read as a yes to publishing.
 */
export function replyUnlessClicked({
  langy,
  watcher,
  text,
}: {
  langy: LangyAdapter;
  watcher: Pick<ConversationWatcher, "questions">;
  text: string;
}): ScriptStep {
  return async (_state, executor) => {
    const { currentTurnId } = langy.state;
    if (watcher.questions.some((ask) => ask.turnId === currentTurnId)) return;
    await executor.user(text);
    await executor.agent();
  };
}
