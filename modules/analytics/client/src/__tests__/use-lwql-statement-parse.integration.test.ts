/**
 * @vitest-environment jsdom
 *
 * The parse-per-pause loop over a describe double keyed by the statement it is asked about.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  LWQL_DESCRIBE_DEBOUNCE_MS,
  useLwqlStatementParse,
  useLwqlStatementParseOf,
  type HeldLwqlStatement,
  type LwqlDescribeResult,
  type LwqlStatementAnswer,
} from "../use-lwql-statement-parse.ts";

type Parsed = { words: string };

const DEFAULT = "SELECT TraceId FROM traces";
const SAVED = "SELECT TraceId FROM traces WHERE Name = 'a'";
const NOT_PRINTABLE = "SELECT TraceId FROM traces GROUP BY Name";

function describer() {
  const answers = new Map<string, LwqlStatementAnswer<Parsed> | "error">();
  const asked: string[] = [];
  let refetches = 0;
  const useDescribe = (query: string): LwqlDescribeResult<Parsed> => {
    if (query.length > 0) asked.push(query);
    const answer = query.length > 0 ? answers.get(query) : undefined;
    return {
      data: answer === "error" ? undefined : answer,
      isFetching: false,
      isError: answer === "error",
      refetch: () => {
        refetches += 1;
      },
    };
  };
  return { answers, asked, useDescribe, refetches: () => refetches };
}

const accept = (statement: string, words = statement): LwqlStatementAnswer<Parsed> => ({
  valid: true,
  parsed: { words },
});

function renderParse({
  initialStatement,
  describe: double,
  printsBack = ({ statement, parsed }) => parsed.words === statement,
}: {
  initialStatement?: string;
  describe: ReturnType<typeof describer>;
  printsBack?: (args: { statement: string; parsed: Parsed }) => boolean;
}) {
  return renderHook(() =>
    useLwqlStatementParse<Parsed>({
      initialStatement,
      initial: { statement: DEFAULT, parsed: { words: DEFAULT } },
      undrawn: { words: "" },
      useDescribe: double.useDescribe,
      printsBack,
    }),
  );
}

const pause = () =>
  act(() => {
    vi.advanceTimersByTime(LWQL_DESCRIBE_DEBOUNCE_MS);
  });

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Feature: A LangWatchQL statement is parsed after each pause in typing", () => {
  /** @scenario "A new statement starts drawn and editable in words" */
  it("draws the default statement without waiting for describe", () => {
    const double = describer();
    const { result } = renderParse({ describe: double });

    expect(result.current.statement).toBe(DEFAULT);
    expect(result.current.parsed).toEqual({ words: DEFAULT });
    expect(result.current.isEditableInWords).toBe(true);
    expect(result.current.check).toEqual({ status: "valid" });
    expect(result.current.isConfirmed).toBe(false);
  });

  /** @scenario "A saved statement waits for its first parse" */
  it("shows the undrawn parse until describe accepts the saved statement", () => {
    const double = describer();
    const { result, rerender } = renderParse({ initialStatement: SAVED, describe: double });

    expect(result.current.parsed).toEqual({ words: "" });
    expect(result.current.check).toEqual({ status: "checking" });
    expect(result.current.isEditableInWords).toBe(false);

    double.answers.set(SAVED, accept(SAVED));
    rerender();

    expect(result.current.parsed).toEqual({ words: SAVED });
    expect(result.current.isConfirmed).toBe(true);
    expect(result.current.isEditableInWords).toBe(true);
  });

  /** @scenario "A statement the printer cannot print back is beyond words" */
  it("marks a parse that does not print the statement back as beyond words", () => {
    const double = describer();
    double.answers.set(NOT_PRINTABLE, accept(NOT_PRINTABLE, DEFAULT));
    const { result } = renderParse({ initialStatement: NOT_PRINTABLE, describe: double });

    expect(result.current.isBeyondWords).toBe(true);
    expect(result.current.isEditableInWords).toBe(false);
  });

  /** @scenario "A statement typed after one beyond words stays beyond words until it is parsed" */
  it("stays beyond words while the next statement is checked", () => {
    const double = describer();
    double.answers.set(NOT_PRINTABLE, accept(NOT_PRINTABLE, DEFAULT));
    const { result, rerender } = renderParse({ initialStatement: NOT_PRINTABLE, describe: double });

    act(() => result.current.writeStatement(SAVED));
    expect(result.current.isBeyondWords).toBe(true);
    pause();
    expect(result.current.check).toEqual({ status: "checking" });
    expect(result.current.isBeyondWords).toBe(true);

    double.answers.set(SAVED, accept(SAVED));
    rerender();
    expect(result.current.isBeyondWords).toBe(false);
    expect(result.current.isEditableInWords).toBe(true);
  });

  /** @scenario "A statement the printer starts to print back opens in words" */
  it("opens in words when the printer changes, and stays open for the next statement", () => {
    const double = describer();
    double.answers.set(NOT_PRINTABLE, accept(NOT_PRINTABLE, DEFAULT));
    let printsAll = false;
    const { result, rerender } = renderParse({
      initialStatement: NOT_PRINTABLE,
      describe: double,
      printsBack: () => printsAll,
    });
    expect(result.current.isBeyondWords).toBe(true);

    printsAll = true;
    rerender();
    expect(result.current.isBeyondWords).toBe(false);
    expect(result.current.isEditableInWords).toBe(true);

    act(() => result.current.writeStatement(SAVED));
    expect(result.current.isBeyondWords).toBe(false);
  });

  /** @scenario "A refused statement keeps the last parse that was accepted" */
  it("keeps the accepted parse while describe refuses the new statement", () => {
    const double = describer();
    double.answers.set(SAVED, accept(SAVED));
    double.answers.set("SELECT", {
      valid: false,
      issues: [{ code: "syntax", message: "No FROM." }],
    });
    const { result } = renderParse({ initialStatement: SAVED, describe: double });

    act(() => result.current.writeStatement("SELECT"));
    pause();

    expect(result.current.check).toEqual({
      status: "invalid",
      issues: [{ code: "syntax", message: "No FROM." }],
    });
    expect(result.current.parsed).toEqual({ words: SAVED });
    expect(result.current.accepted).toEqual({ words: SAVED });
  });

  /** @scenario "An issue in a statement that starts with blank lines points at the shown text" */
  it("moves the issue past the leading blank line and indent", () => {
    const double = describer();
    double.answers.set(SAVED, accept(SAVED));
    double.answers.set("SELECT", {
      valid: false,
      issues: [{ code: "syntax", message: "No FROM.", at: { line: 1, column: 3 } }],
    });
    const { result } = renderParse({ initialStatement: SAVED, describe: double });

    act(() => result.current.writeStatement("\n  SELECT"));
    pause();

    expect(result.current.check).toMatchObject({
      status: "invalid",
      issues: [{ code: "syntax", at: { line: 2, column: 5 } }],
    });
  });

  /** @scenario "A describe that fails offers a retry" */
  it("says the check failed and asks describe again on retry", () => {
    const double = describer();
    double.answers.set(SAVED, "error");
    const { result } = renderParse({ initialStatement: SAVED, describe: double });

    expect(result.current.check).toEqual({ status: "failed" });
    act(() => result.current.retry());

    expect(double.refetches()).toBe(1);
  });

  /** @scenario "An answer for an older statement is ignored" */
  it("does not confirm a new statement with the answer for the old one", () => {
    const double = describer();
    double.answers.set(SAVED, accept(SAVED));
    const { result } = renderParse({ initialStatement: SAVED, describe: double });

    act(() => result.current.writeStatement(`${SAVED} AND Name = 'b'`));

    expect(result.current.isConfirmed).toBe(false);
    expect(result.current.check).toEqual({ status: "checking" });
    expect(double.asked.every((query) => query === SAVED)).toBe(true);
  });

  /** @scenario "An edit in words prints the statement at once" */
  it("prints a words edit into the statement before describe answers", () => {
    const double = describer();
    double.answers.set(SAVED, accept(SAVED));
    const { result } = renderParse({ initialStatement: SAVED, describe: double });
    const printed = "SELECT TraceId FROM traces WHERE Name = 'c'";

    act(() => result.current.editParsed({ parsed: { words: printed }, statement: printed }));

    expect(result.current.statement).toBe(printed);
    expect(result.current.parsed).toEqual({ words: printed });
    expect(result.current.isEditableInWords).toBe(true);
    expect(result.current.check).toEqual({ status: "valid" });
  });

  /** @scenario "Typing back to a statement printed from words shows its words at once" */
  it("shows a printed statement's words again when it is typed back before the parse", () => {
    const double = describer();
    const { result } = renderParse({ describe: double });
    const printed = "SELECT TraceId FROM traces WHERE Name = 'c'";

    act(() => result.current.editParsed({ parsed: { words: printed }, statement: printed }));
    act(() => result.current.writeStatement(`${printed} `));
    expect(result.current.parsed).toEqual({ words: DEFAULT });
    act(() => result.current.writeStatement(printed));

    expect(result.current.parsed).toEqual({ words: printed });
    expect(result.current.isEditableInWords).toBe(true);
  });

  describe("given a statement the caller holds", () => {
    function renderHeld({
      held,
      describe: double,
    }: {
      held: HeldLwqlStatement<Parsed>;
      describe: ReturnType<typeof describer>;
    }) {
      return renderHook(
        (props: { held: HeldLwqlStatement<Parsed> }) =>
          useLwqlStatementParseOf<Parsed>({
            held: props.held,
            undrawn: { words: "" },
            useDescribe: double.useDescribe,
            printsBack: ({ statement, parsed }) => parsed.words === statement,
          }),
        { initialProps: { held } },
      );
    }

    /** @scenario "A statement replaced by its holder is parsed like a typed one" */
    it("keeps the last accepted words until describe accepts the new statement", () => {
      const double = describer();
      double.answers.set(SAVED, accept(SAVED));
      double.answers.set(DEFAULT, accept(DEFAULT));
      const { result, rerender } = renderHeld({ held: { statement: SAVED }, describe: double });

      rerender({ held: { statement: DEFAULT } });
      expect(result.current.statement).toBe(DEFAULT);
      expect(result.current.parsed).toEqual({ words: SAVED });
      expect(result.current.isConfirmed).toBe(false);

      pause();
      expect(result.current.parsed).toEqual({ words: DEFAULT });
      expect(result.current.accepted).toEqual({ words: DEFAULT });
      expect(result.current.isConfirmed).toBe(true);
    });

    /** @scenario "Words printed by the holder show at once" */
    it("draws a statement printed from outside before describe answers", () => {
      const double = describer();
      double.answers.set(SAVED, accept(SAVED));
      const { result, rerender } = renderHeld({ held: { statement: SAVED }, describe: double });

      rerender({ held: { statement: DEFAULT, print: { parsed: { words: DEFAULT } } } });

      expect(result.current.parsed).toEqual({ words: DEFAULT });
      expect(result.current.isEditableInWords).toBe(true);
      expect(result.current.check).toEqual({ status: "valid" });
      expect(result.current.isConfirmed).toBe(false);
    });
  });
});
