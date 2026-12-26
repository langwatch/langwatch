import { describe, expect, it } from "vitest";

import {
  judgeOverSelection,
  judgeSourceOf,
  sourceAfterEdit,
  sourceOverQuery,
  sourceWithRename,
  type JudgeSource,
} from "../online-evaluation-judge-source.ts";
import {
  CONVERSATION_DEFAULT_PROMPTS,
  DEFAULT_JUDGE,
  withMessages,
  withPrompt,
  type JudgeMessage,
} from "../online-evaluation-judge.ts";

type Selection = JudgeSource["over"];
type Rename = Parameters<typeof sourceWithRename>[0]["rename"];

const over = (level: Selection["level"], variables: readonly string[]): Selection => ({
  level,
  variables,
});
const TRACE = over("trace", ["input", "output"]);
const TALK = over("conversation", ["conversation"]);
const BOTH = over("conversation", ["output", "conversation"]);

/** A prompt in the editor: what the member does to it, and what it shows. */
class Prompt {
  private constructor(
    readonly source: JudgeSource,
    readonly over: Selection,
  ) {}

  static written(prompt: string, over: Selection) {
    return Prompt.opened({ ...DEFAULT_JUDGE, prompt }, over);
  }

  static saved(prompt: string, over: Selection) {
    return Prompt.opened({ ...DEFAULT_JUDGE, prompt }, over, false);
  }

  static opened(judge: JudgeSource["judge"], over: Selection, followsDefaults = true) {
    const source = judgeSourceOf({ judge, level: over.level, followsDefaults });
    return new Prompt(source, over).query(over);
  }

  get judge() {
    return judgeOverSelection({ source: this.source, selection: this.over });
  }

  get shown() {
    return this.judge.prompt;
  }

  /** Whether the prompt is still what the last change of the query made it. */
  get isUnedited() {
    return this.source.texts[0]?.replaced?.after === this.shown;
  }

  get messages() {
    return this.judge.messages.map(({ content }) => content);
  }

  query(selection: Selection) {
    return new Prompt(sourceOverQuery({ source: this.source, selection }), selection);
  }

  rename(rename: Rename) {
    const variables = this.over.variables?.map((one) => (one === rename.from ? rename.to : one));
    const source = sourceWithRename({ source: this.source, rename });
    return new Prompt(source, this.over).query({ ...this.over, variables });
  }

  type(...texts: readonly string[]) {
    return texts.reduce<Prompt>(
      (held, prompt) => held.edited(withPrompt({ judge: held.judge, prompt })),
      this,
    );
  }

  withMessages(messages: readonly JudgeMessage[]) {
    return this.edited(withMessages({ judge: this.judge, messages }));
  }

  private edited(next: JudgeSource["judge"]) {
    const source = sourceAfterEdit({ source: this.source, next, selection: this.over });
    return new Prompt(source, this.over);
  }
}

const POLITE = "Is {{output}} polite?";
const COMPARE = "Compare {{output}} with {{conversation}}.";
const RENAMED = { from: "output", to: "answer" };

describe("given a prompt shown over a query", () => {
  /** @scenario "Only a variable the query lost is replaced in an edited question" */
  it("keeps a renamed variable apart from a new column with its old name", () => {
    const selected = over("trace", ["input", "answer", "output"]);
    const prompt = Prompt.written(POLITE, TRACE)
      .rename(RENAMED)
      .query(selected)
      .type("Compare {{answer}} with {{output}}.")
      .query(over("trace", ["input", "answer", "output", "topic"]));
    expect(prompt.shown).toBe("Compare {{answer}} with {{output}}.");
  });

  /** @scenario "Only a variable the query lost is replaced in an edited question" */
  it("keeps a name typed after a rename once the query selects both", () => {
    const prompt = Prompt.written("Rate {{output}}.", TRACE)
      .rename(RENAMED)
      .type("Rate {{answer}}. Compare {{output}}.")
      .query(over("trace", ["input", "answer", "output"]));
    expect(prompt.shown).toBe("Rate {{answer}}. Compare {{output}}.");
  });

  /** @scenario "Only a variable the query lost is replaced in an edited question" */
  it("keeps a renamed variable at the other view when its query selects the new name", () => {
    const prompt = Prompt.written(POLITE, TRACE)
      .rename(RENAMED)
      .query(over("conversation", ["output", "answer"]));
    expect(prompt.shown).toBe("Is {{answer}} polite?");
  });

  /** @scenario "An edit typed and taken back leaves the question's own words" */
  it("gives the words back when a cleared prompt is undone after a column was added", () => {
    const there = Prompt.written(POLITE, TRACE).query(TALK);
    const prompt = there
      .type("")
      .query(over("conversation", ["conversation", "topic"]))
      .type(there.shown)
      .query(TRACE);
    expect(prompt.shown).toBe(POLITE);
  });

  /** @scenario "An edited question gives a variable back when one variable is behind it" */
  it("gives a variable back beside one typed directly before it", () => {
    const selected = over("conversation", ["conversation", "topic"]);
    const prompt = Prompt.written(POLITE, TRACE)
      .query(selected)
      .type("Is {{topic}} and {{conversation}} polite?")
      .query(TRACE);
    expect(prompt.shown).toBe("Is {{topic}} and {{output}} polite?");
  });

  /** @scenario "An edited question gives a variable back when one variable is behind it" */
  it("gives a variable back that was broken, and mended after edits on both sides", () => {
    const prompt = Prompt.written(POLITE, TRACE)
      .query(TALK)
      .type(
        "Is {{conversation} polite?",
        "So is {{conversation} polite?",
        "So is {{conversation} polite?!",
        "So is {{conversation}} polite?!",
      )
      .query(TRACE);
    expect(prompt.shown).toBe("So is {{output}} polite?!");
  });

  /** @scenario "Only a variable the query lost is replaced in an edited question" */
  it("keeps the variable left of two that read alike", () => {
    const prompt = Prompt.written(COMPARE, BOTH)
      .query(TALK)
      .type("Compare  with {{conversation}}.", "Compare {{conversation}}.")
      .query(BOTH);
    expect(prompt.shown).toBe("Compare {{conversation}}.");
  });

  /** @scenario "A name written in the question ahead of the query stays" */
  it("forgets a name typed ahead of the query once the view changes", () => {
    const prompt = Prompt.written("Was {{conversation}} kind?", TALK)
      .type("Was {{output}} kind?")
      .query(TRACE)
      .type("", POLITE);
    expect(prompt.query(TALK).shown).toBe("Is {{conversation}} polite?");
  });

  /** @scenario "A name written in the question ahead of the query stays" */
  it("treats a new message like the ones before it", () => {
    const first = { role: "user" as const, content: "Ahead {{input}}." };
    const judge = withMessages({ judge: DEFAULT_JUDGE, messages: [first] });
    const there = Prompt.opened(judge, TALK).query(over("conversation", ["conversation", "topic"]));
    expect(there.messages).toEqual(["Ahead {{input}}."]);
    const prompt = there
      .query(TRACE)
      .withMessages([first, { role: "user", content: "Check {{input}}." }])
      .query(TALK);
    expect(prompt.messages).toEqual(["Ahead {{conversation}}.", "Check {{conversation}}."]);
  });

  /** @scenario "An edited question gives a variable back when one variable is behind it" */
  it("reads the view's variables when messages are edited as one prompt", () => {
    const messages = ["Asked {{input}}.", "Told {{output}}."].map((content) => ({
      role: "user" as const,
      content,
    }));
    const judge = withMessages({ judge: DEFAULT_JUDGE, messages });
    const there = Prompt.opened(judge, TRACE).query(TALK);
    const prompt = there.type(`${there.shown}!`).query(TRACE);
    expect(prompt.shown).toBe("Asked {{input}} and {{output}}.\n\nTold {{input}} and {{output}}.!");
  });

  /** @scenario "Only a variable the query lost is replaced in an edited question" */
  it("keeps a renamed variable, now missing, when another column has its old name", () => {
    const prompt = Prompt.written(POLITE, TRACE)
      .rename(RENAMED)
      .query(over("trace", ["input", "answer", "output"]))
      .type("Compare {{answer}} with {{output}}.")
      .query(TRACE);
    expect(prompt.shown).toBe("Compare {{answer}} with {{output}}.");
    expect(prompt.query(over("trace", ["input", "output", "topic"])).shown).toBe(prompt.shown);
  });

  /** @scenario "The words a member typed never change" */
  it("keeps a variable written twice when another one is replaced by it", () => {
    const written = "Repeat {{input}} and {{input}}. Context {{conversation}}.";
    const prompt = Prompt.written(written, over("conversation", ["input", "conversation"]));
    expect(prompt.query(over("trace", ["input"])).shown).toBe(
      "Repeat {{input}} and {{input}}. Context {{input}}.",
    );
  });

  /** @scenario "The words a member typed never change" */
  it("keeps one variable of two joined ones when the query loses the other", () => {
    const joined = Prompt.written(
      "Rate {{topic}} and {{output}}.",
      over("trace", ["topic", "output"]),
    );
    const after = joined.query(over("conversation", ["topic", "conversation"]));
    expect(after.shown).toBe("Rate {{topic}} and {{conversation}}.");
    expect(touchedOf({ before: joined, after })).toEqual([]);
    const dropped = Prompt.written("Rate {{conversation}}.", after.over);
    expect(touchedOf({ before: joined, after: dropped })).toEqual(["{{topic}} and {{output}}"]);
  });

  /** @scenario "Messages that read alike keep their own words" */
  it("keeps each message's own words when only a role is changed", () => {
    const system = { role: "system" as const, content: "{{input}}" };
    const user = { role: "user" as const, content: "{{output}}" };
    const judge = withMessages({ judge: DEFAULT_JUDGE, messages: [system, user] });
    const there = Prompt.opened(judge, TRACE).query(TALK);
    const [first, ...others] = there.judge.messages;
    const edited = there.withMessages([{ ...system, ...first, role: "user" }, ...others]);
    expect(edited.query(TRACE).messages).toEqual(["{{input}}", "{{output}}"]);
  });

  /** @scenario "A question is never reworded to a variable the query does not select" */
  it("keeps the variable of a saved default question when a column is added", () => {
    const written = CONVERSATION_DEFAULT_PROMPTS.pass_fail;
    const there = Prompt.saved(written, TALK).query(over("trace", ["output"]));
    expect(there.shown).toContain("Conversation:\n{{output}}");
    expect(there.query(over("trace", ["output", "topic"])).shown).toBe(there.shown);
  });

  /** @scenario "The words a member typed never change" */
  it("leaves a variable named like a built-in of the language", () => {
    const prompt = Prompt.written("Is {{output}} a {{constructor}}?", TRACE).query(TALK);
    expect(prompt.shown).toBe("Is {{conversation}} a {{constructor}}?");
  });

  it("holds a long prompt as typed, key press by key press", () => {
    const long = "Rate {{conversation}} on tone, facts and length. ".repeat(1000);
    const prompt = Prompt.written(long, TALK).type(
      ...[1, 2, 3].map((one) => long + "!".repeat(one)),
    );
    expect(prompt.shown).toBe(`${long}!!!`);
  });
});

/** The same numbers for the same seed, so a failure names the walk to run again. */
function randomOf(seed: number) {
  let state = seed;
  const below = (limit: number) => {
    state = (state * 48271) % 2147483647;
    return state % limit;
  };
  const pick = <Item>(items: readonly [Item, ...Item[]]): Item =>
    items[below(items.length)] ?? items[0];
  return { below, pick };
}

const VARIABLES = /\{\{[^{}]+\}\}(?: and \{\{[^{}]+\}\})*/g;
const wordsAround = (prompt: string) => prompt.replace(VARIABLES, "{}");
const variablesIn = (prompt: string) => prompt.match(VARIABLES) ?? [];
const namesIn = (prompt: string): readonly string[] => prompt.match(/[^{}]+(?=\}\})/g) ?? [];
const isSelected = (name: string, { variables = [] }: Selection) => variables.includes(name);

/** The joined variables of a prompt that lost one the query selects, or changed without a loss. */
function touchedOf({ before, after }: { before: Prompt; after: Prompt }) {
  const now = variablesIn(after.shown);
  return variablesIn(before.shown).filter((group, at) => {
    const names = namesIn(group);
    const kept = names.filter((name) => isSelected(name, after.over));
    if (kept.length === names.length) return group !== now[at];
    return !kept.every((name) => namesIn(now[at] ?? "").includes(name));
  });
}

/** Random edits, renames and query changes of one prompt, each rule checked at every step. */
function brokenRulesOf(seed: number): string[] {
  const { below, pick } = randomOf(seed);
  const anyQuery = () => {
    const level = pick<Selection["level"]>(["trace", "conversation"]);
    const own = level === "trace" ? TRACE.variables : TALK.variables;
    const kept = ["input", "output", "conversation", "topic", "answer"].filter(
      () => below(2) === 0,
    );
    return over(level, pick([own ?? [], own ?? [], kept]));
  };
  const variableOf = ({ variables = [] }: Selection) => {
    const name = [...variables, undefined][below(variables.length + 1)];
    const second = variables[below(3)];
    if (name && second) return ` {{${name}}} and {{${second}}}`;
    return name ? ` {{${name}}}` : "";
  };
  const start = anyQuery();
  const words = [0, 1, 2, 3].map((one) => `w${one}w${variableOf(start)}`).join(". ");
  let prompt = Prompt.written(words, start);
  const broken: string[] = [];
  const check = (rule: string, isKept: boolean) => {
    if (!isKept) broken.push(`${seed}: ${rule}: ${prompt.shown}`);
  };
  const type = (...texts: readonly string[]) => {
    prompt = prompt.type(...texts);
    check("shows what was typed", prompt.shown === texts.at(-1));
  };
  const change = (next: Prompt) => {
    const before = prompt;
    prompt = next;
    check("words stay", wordsAround(before.shown) === wordsAround(next.shown));
    const isKept = before.isUnedited || touchedOf({ before, after: next }).length === 0;
    check("selected names stay", isKept);
  };
  const isBackAfter = (queries: readonly Selection[]) => {
    const { shown, over: here, isUnedited } = prompt;
    const isAnswered = namesIn(shown).every((one) => isSelected(one, here));
    if (isUnedited || !isAnswered) return true;
    const away = queries.reduce((held, one) => held.query(one), prompt);
    return away.query(here).shown === shown;
  };
  const steps = [
    () => change(prompt.query(anyQuery())),
    () => change(prompt.query(anyQuery())),
    () => {
      const [from] = prompt.over.variables ?? [];
      const to = `column_${below(1000)}`;
      if (from !== undefined) prompt = prompt.rename({ from, to });
    },
    () => type(prompt.shown.replace("w1w", `n${below(100)}n${variableOf(prompt.over)}. w1w`)),
    () => type(prompt.shown.replace(/n\d+n[^.]*\. /, "")),
    () => type("", prompt.shown),
  ] as const;
  for (let step = 0; step < 12; step++) {
    pick(steps)();
    const away = [anyQuery(), anyQuery(), anyQuery()];
    check("comes back unedited", isBackAfter(away));
  }
  return broken;
}

describe("given any order of edits, renames and query changes", () => {
  /** @scenario "The words a member typed never change" */
  it("changes whole variables only, and gives an unedited prompt back", () => {
    const seeds = Array.from({ length: 300 }, (_, index) => index + 1);
    expect(seeds.flatMap(brokenRulesOf)).toEqual([]);
  });
});
