import { describe, expect, it } from "vitest";

import {
  judgeOverSelection,
  judgeSourceOf,
  sourceAfterEdit,
  sourceOverQuery,
  sourceWithRename,
  type JudgeSource,
} from "../online-evaluation-judge-source.ts";
import { DEFAULT_JUDGE, withMessages, withPrompt } from "../online-evaluation-judge.ts";

type Selection = Parameters<typeof judgeOverSelection>[0]["selection"];
type Level = Selection["level"];

const COLUMNS = ["input", "output", "conversation"] as const;
type Column = (typeof COLUMNS)[number];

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

/** What the member wrote: words of their own, each with the column that follows it. */
type Written = Readonly<{ word: string; column?: Column | undefined; joint: string }>[];

/**
 * A member who writes a prompt, then edits it, renames columns and changes the query at random.
 * What they wrote is kept beside it by the test, so the expected prompt never comes from the model.
 */
class Walk {
  private readonly random;
  private readonly written: Written = [];
  /** Each view's columns by the name the member gave them there. */
  private readonly names: Record<Level, Record<Column, string>>;
  private query: Readonly<{ level: Level; columns: readonly Column[] }>;
  private source: JudgeSource;
  readonly steps: string[] = [];
  /** Each edit after which the prompt shown was not the one typed. */
  readonly changed: string[] = [];

  constructor(seed: number) {
    this.random = randomOf(seed);
    const own = { input: "input", output: "output", conversation: "conversation" };
    this.names = { trace: { ...own }, conversation: { ...own } };
    this.query = this.anyQuery();
    const count = 2 + this.random.below(4);
    for (let index = 0; index < count; index++) this.written.push(this.anyWords(`w${index}w`));
    const judge = { ...DEFAULT_JUDGE, prompt: this.expected(this.query.level) };
    const { selection } = this;
    const opened = judgeSourceOf({ judge, level: selection.level });
    this.source = sourceOverQuery({ source: opened, selection });
    this.steps.push(`open ${JSON.stringify(selection)} ${judge.prompt}`);
  }

  /** What the member wrote, over a query that selects every column of a view. */
  expected(level: Level): string {
    return this.written
      .map(({ word, column, joint }) =>
        column ? `${word} {{${this.names[level][column]}}}${joint}` : `${word}${joint}`,
      )
      .join("");
  }

  shownOverAll(level: Level): string {
    this.moveTo({ level, columns: COLUMNS });
    return this.shown;
  }

  step(index: number) {
    const act = this.random.pick([
      () => this.moveTo(this.anyQuery()),
      () => this.moveTo(this.anyQuery()),
      () => this.rename(`column_${index}`),
      () => this.insert(`n${index}n`),
      () => this.insert(`n${index}n`),
      () => this.remove(),
      () => this.breakAndMend(),
      () => this.clearAndUndo(),
    ]);
    act();
  }

  get shown(): string {
    return judgeOverSelection({ source: this.source, selection: this.selection }).prompt;
  }

  private get selection(): Selection {
    const { level, columns } = this.query;
    return { level, variables: columns.map((column) => this.names[level][column]) };
  }

  private anyQuery() {
    const level = this.random.pick<Level>(["trace", "conversation"]);
    const own = level === "trace" ? (["input", "output"] as const) : (["conversation"] as const);
    const kept = COLUMNS.filter(() => this.random.below(2) === 0);
    return { level, columns: this.random.pick<readonly Column[]>([own, own, COLUMNS, kept]) };
  }

  private anyWords(word: string) {
    const column = [undefined, ...this.query.columns][
      this.random.below(this.query.columns.length + 1)
    ];
    return { word, column, joint: this.random.pick([" ", " and ", ". "]) };
  }

  private moveTo(query: Walk["query"]) {
    this.query = query;
    this.steps.push(`query ${JSON.stringify(this.selection)}`);
    this.source = sourceOverQuery({ source: this.source, selection: this.selection });
  }

  /** Renames a selected column to a new name, or to a column's own name that is free again. */
  private rename(name: string) {
    const { level, columns } = this.query;
    const column = columns[this.random.below(columns.length || 1)];
    if (column === undefined) return;
    const from = this.names[level][column];
    const taken = Object.values(this.names[level]);
    const free = COLUMNS.filter((one) => !taken.includes(one));
    const to = this.random.pick([name, ...free]);
    this.names[level][column] = to;
    this.steps.push(`rename ${from} to ${to}`);
    const source = sourceWithRename({ source: this.source, rename: { from, to }, level });
    this.source = sourceOverQuery({ source, selection: this.selection });
  }

  /** The prompt typed as `prompt`, which must then be what is shown. */
  private type(prompt: string) {
    const { selection } = this;
    this.steps.push(`type ${prompt}`);
    const next = withPrompt({
      judge: judgeOverSelection({ source: this.source, selection }),
      prompt,
    });
    this.source = sourceAfterEdit({ source: this.source, next, selection });
    if (this.shown !== prompt) this.changed.push(prompt);
  }

  /** New words before some the member wrote, typed one key press at a time. */
  private insert(word: string) {
    const at = this.random.below(this.written.length);
    const added = this.anyWords(word);
    const before = this.written[at]?.word ?? "";
    this.written.splice(at, 0, added);
    const name = added.column && this.names[this.query.level][added.column];
    const typed = `${word}${name ? ` {{${name}}}` : ""}${added.joint}`;
    const place = this.shown.indexOf(before);
    const [start, end] = [this.shown.slice(0, place), this.shown.slice(place)];
    for (let length = 1; length <= typed.length; length++) {
      this.type(start + typed.slice(0, length) + end);
    }
  }

  /** A word the member wrote taken out, with no variable beside it. */
  private remove() {
    const at = this.written.findIndex(({ column }) => column === undefined);
    const one = this.written[at];
    if (one === undefined || this.written.length === 1) return;
    this.written.splice(at, 1);
    this.type(this.shown.replace(one.word + one.joint, ""));
  }

  /** The end of a variable deleted, a word typed elsewhere, and the variable typed back. */
  private breakAndMend() {
    const { shown } = this;
    const end = shown.lastIndexOf("}}");
    if (end < 0) return;
    this.type(`${shown.slice(0, end - 1)}${shown.slice(end + 2)}`);
    this.type(`${shown.slice(0, end)}${shown.slice(end + 2)}`);
    this.type(shown);
  }

  private clearAndUndo() {
    const { shown } = this;
    this.type("");
    this.type(shown);
  }
}

describe("given a prompt in the member's own words", () => {
  /** @scenario "A member's own words are never lost" */
  it("keeps them over any order of edits, renames and query changes", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const walk = new Walk(seed);
      for (let index = 0; index < 12; index++) walk.step(index);
      expect({ seed, changed: walk.changed }).toEqual({ seed, changed: [] });
      for (const level of ["trace", "conversation"] as const) {
        const shown = walk.shownOverAll(level);
        const { steps } = walk;
        expect({ seed, steps, shown }).toEqual({ seed, steps, shown: walk.expected(level) });
      }
    }
  });

  /** @scenario "A member's own words are never lost" */
  it("keeps those of every message when all of them are edited as one prompt", () => {
    const messages = [
      { role: "user" as const, content: "Asked {{input}}." },
      { role: "user" as const, content: "Told {{output}}." },
    ];
    const over = (level: Level, variables: readonly string[]) => ({ level, variables });
    const trace = over("trace", ["input", "output"]);
    const selection = over("conversation", ["conversation"]);
    const judge = withMessages({ judge: DEFAULT_JUDGE, messages });
    const opened = judgeSourceOf({ judge, level: "trace" });
    const source = sourceOverQuery({ source: opened, selection: trace });
    const there = judgeOverSelection({ source, selection });
    const next = withPrompt({ judge: there, prompt: `${there.prompt}!` });
    const edited = sourceAfterEdit({ source, next, selection });
    expect(judgeOverSelection({ source: edited, selection: trace }).prompt).toBe(
      "Asked {{input}}.\n\nTold {{output}}.!",
    );
  });
});
