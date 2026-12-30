/** Spec: modules/data-privacy/specs/pii-line-answer-reuse.feature */
import { redactionMarkerRanges } from "@langwatch/redaction";
import { describe, expect, it } from "vitest";

import {
  clearPlannedBatch,
  unitedLineAnswers,
  withoutNestedMarkers,
} from "../pii-line-answers.rules.ts";
import {
  layoutOf,
  PII_LINE_ANSWER_MIN_CHARACTERS,
  skippedRangesOf,
} from "../pii-line-layout.rules.ts";
import { findHeldLines, planBatch } from "../pii-line-plan.rules.ts";
import type { PieceAnswer, SplitPiece } from "../pii-redaction-split.rules.ts";

const line = (words: string) => words.padEnd(PII_LINE_ANSWER_MIN_CHARACTERS + 5, ".");
const textsOf = (text: string, pieces: readonly SplitPiece[]) =>
  pieces.map((piece) => text.slice(piece.start, piece.end));

describe("layoutOf", () => {
  describe("given real and escaped line breaks", () => {
    it("cuts at both, but not at an escaped backslash before an n", () => {
      const text = `first line\nsecond\\nthird\\\\nstill third`;

      const lines = layoutOf(text).segments.map((s) => text.slice(s.start, s.end));

      expect(lines).toEqual(["first line", "second", "third\\\\nstill third"]);
    });
  });

  describe("given lines of different kinds", () => {
    /** @scenario "Short lines are always sent" */
    it("keeps lines of 40 characters or more, sends shorter ones, never sends punctuation", () => {
      const text = `${line("A long enough line")}\nAna Silva\n},`;

      expect(layoutOf(text).segments.map((s) => s.kind)).toEqual(["cacheable", "short", "inert"]);
    });
  });
});

describe("layoutOf, given a long run of blank lines", () => {
  it("finds only the lines around it", () => {
    const text = `first line\n${" \n".repeat(5_000)}last line`;

    const lines = layoutOf(text).segments.map((s) => text.slice(s.start, s.end));

    expect(lines).toEqual(["first line", "last line"]);
  });
});

describe("layoutOf, given a long run of backslashes with no escape after it", () => {
  it("reads it in linear time and finds no break in it", () => {
    const text = `start ${"\\".repeat(200_000)}x end\\nnext`;
    const startedAt = performance.now();

    const lines = layoutOf(text).segments.map((s) => text.slice(s.start, s.end));

    expect(performance.now() - startedAt).toBeLessThan(500);
    expect(lines).toEqual([text.slice(0, -"\\nnext".length), "next"]);
  });
});

describe("skippedRangesOf", () => {
  /** @scenario "Base64, long hex runs and random tokens are never sent and never masked" */
  it("skips base64 data, a hex digest and a random token, but no words, cards or IBANs", () => {
    const base64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg";
    const hex = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
    const words = "ThisIsAVeryLongIdentifierNameThatGoesOnAndOnForeverAndEverAndEver123";
    const token =
      "Umd2iCLuYk1I/OFexcp5y9YCy39MIVelFlVpkfIu+Me173sY0f9BxZNw77CFhlHUSpNsEbexRMSP4E3zxqPo2g";
    const path = "/users/JohnSmith/documents/projects/2024/reports/quarterly-summary-final";
    const text = [
      `img data:image/png;base64,${base64} sha ${hex} key ${token}`,
      `id ${words} at ${path} card 4111111111111111 iban NL91ABNA0417164300`,
    ].join(" ");

    const skipped = skippedRangesOf(text).map((r) => text.slice(r.start, r.end));

    expect(skipped).toEqual([base64, hex, token]);
  });
});

describe("planBatch", () => {
  const prompt = [
    line("You are the assistant of a bank"),
    line("Answer briefly"),
    line("Never guess"),
  ].join("\n");

  describe("given a text with nothing held", () => {
    it("sends it whole, as before lines", () => {
      const plan = planBatch({
        texts: [prompt],
        layouts: [layoutOf(prompt)],
        held: [[]],
        splitting: false,
      });

      expect(plan.texts).toEqual([{ kind: "fresh" }]);
      expect(plan.pieces).toEqual([{ text: 0, start: 0, end: prompt.length, whole: true }]);
    });
  });

  describe("given held lines around new ones", () => {
    /** @scenario "Only the changed lines of a text are sent, together with their new neighbours" */
    it("sends each run of new lines once, neighbours together", () => {
      const text = [
        line("You are the assistant of a bank"),
        "new one",
        "new two",
        line("Never guess"),
        "tail",
      ].join("\n");
      const layout = layoutOf(text);
      const held = layout.segments.map((segment, at) =>
        at === 0 || at === 3 ? findHeldLines({ text, segment, findings: [] })[0] : undefined,
      );

      const plan = planBatch({ texts: [text], layouts: [layout], held: [held], splitting: false });

      expect(textsOf(text, plan.pieces)).toEqual(["new one\nnew two", "tail"]);
      expect(plan.texts[0]).toMatchObject({ kind: "lines" });
    });
  });

  describe("given a skipped token between two new lines", () => {
    it("never sends a run across it", () => {
      const hex = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
      const text = `Ana asked ${hex} about Rui`;

      const plan = planBatch({
        texts: [text],
        layouts: [layoutOf(text)],
        held: [[]],
        splitting: false,
      });

      expect(textsOf(text, plan.pieces)).toEqual(["Ana asked", "about Rui"]);
    });
  });

  describe("given a short text that reads as escaped JSON", () => {
    /** @scenario "A line the model would read as JSON sends its text as before lines" */
    it("sends it whole when its one line would read as JSON alone", () => {
      const text = `{"content":"Ana said \\"hi\\""}`;

      const plan = planBatch({
        texts: [text],
        layouts: [layoutOf(text)],
        held: [[]],
        splitting: false,
      });

      expect(plan.texts).toEqual([{ kind: "fresh" }]);
      expect(plan.pieces[0]).toMatchObject({ whole: true });
    });

    it("sends its escaped lines as fragments when it has several", () => {
      const text = `[{"role":"system","content":"${line("You are the assistant")}\\n${line("Never guess")}"}]`;

      const plan = planBatch({
        texts: [text],
        layouts: [layoutOf(text)],
        held: [[]],
        splitting: false,
      });

      expect(plan.texts[0]).toMatchObject({ kind: "lines" });
      expect(plan.pieces.every((piece) => !piece.whole)).toBe(true);
    });

    /** @scenario "Without a store for line answers, escaped JSON is sent whole" */
    it("sends it whole when none of its lines is long enough to keep", () => {
      const text = `[{"content":"Ana said hi\\nRui said bye"}]`;

      const plan = planBatch({
        texts: [text],
        layouts: [layoutOf(text)],
        held: [[]],
        splitting: false,
      });

      expect(plan.texts).toEqual([{ kind: "fresh" }]);
      expect(plan.pieces).toEqual([{ text: 0, start: 0, end: text.length, whole: true }]);
    });

    /** @scenario "Without a store for line answers, escaped JSON is sent whole" */
    it("sends it whole when line answers cannot be kept", () => {
      const text = `[{"role":"system","content":"${line("You are the assistant")}\\n${line("Never guess")}"}]`;

      const plan = planBatch({
        texts: [text],
        layouts: [layoutOf(text)],
        held: [[]],
        splitting: false,
        keeping: false,
      });

      expect(plan.texts).toEqual([{ kind: "fresh" }]);
      expect(plan.pieces[0]).toMatchObject({ whole: true });
    });
  });

  describe("given split calls", () => {
    it("caps a run of new lines at a piece", () => {
      const text = Array.from({ length: 200 }, (_, n) => line(`line ${n} of a long prompt`)).join(
        "\n",
      );
      const hex = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
      const withSkip = `${text}\n${hex}`;

      const plan = planBatch({
        texts: [withSkip],
        layouts: [layoutOf(withSkip)],
        held: [[]],
        splitting: true,
      });

      expect(plan.pieces.length).toBeGreaterThan(2);
      expect(plan.pieces.every((piece) => piece.end - piece.start <= 4_000)).toBe(true);
    });
  });
});

describe("clearPlannedBatch", () => {
  const answerOf = ({
    text,
    piece,
    names,
  }: {
    text: string;
    piece: SplitPiece;
    names: string[];
  }) => {
    const sent = text.slice(piece.start, piece.end);
    const findings = names.flatMap((name) =>
      [...sent.matchAll(new RegExp(name, "g"))].map((match) => ({
        entity_type: "PERSON",
        start: Array.from(sent.slice(0, match.index)).length,
        end: Array.from(sent.slice(0, match.index)).length + Array.from(name).length,
        score: 0.9,
      })),
    );
    let anonymized = sent;
    for (const name of names) anonymized = anonymized.replaceAll(name, "<PERSON>");
    return { piece, findings, anonymized } satisfies PieceAnswer;
  };

  describe("given markers already in the text", () => {
    /** @scenario "A mask never lands on a redaction marker already in the text" */
    it("leaves them as they were when the model reports PERSON as a name", () => {
      const text = "Dear <PERSON> and [PERSON], Ana called about [EMAIL_ADDRESS]";
      const layouts = [layoutOf(text)];
      const plan = planBatch({ texts: [text], layouts, held: [[]], splitting: false });
      const answers = plan.pieces.map((piece) =>
        answerOf({ text, piece, names: ["PERSON", "Ana"] }),
      );

      const cleared = clearPlannedBatch({ texts: [text], layouts, plan, answers });

      expect(cleared).toMatchObject({
        texts: ["Dear <PERSON> and [PERSON], [PERSON] called about [EMAIL_ADDRESS]"],
      });
      expect(redactionMarkerRanges("x <[PERSON]> y")).toEqual([{ start: 2, end: 12 }]);
    });
  });

  describe("given a first-person pronoun the model read as a person", () => {
    /** @scenario "A first-person pronoun the analysis service reads as a person is not redacted" */
    it("keeps the pronoun and masks the real name beside it", () => {
      const text = "I'm sorry, Ana Silva. I've checked.";
      const layouts = [layoutOf(text)];
      const plan = planBatch({ texts: [text], layouts, held: [[]], splitting: false });
      const answers = plan.pieces.map((piece) =>
        answerOf({ text, piece, names: ["I", "Ana Silva"] }),
      );

      const cleared = clearPlannedBatch({ texts: [text], layouts, plan, answers });

      expect(cleared).toMatchObject({ texts: ["I'm sorry, [PERSON]. I've checked."] });
    });
  });

  describe("given a held line and a new line naming the same person", () => {
    /** @scenario "A name found in a new line is masked in the held lines of the same text" */
    it("masks the name in the held line too", () => {
      const heldText = line("Our customer Maria likes the blue plan");
      const text = `${heldText}\nMaria Lopez called about her card`;
      const layout = layoutOf(text);
      const held = layout.segments.map((segment, at) =>
        at === 0 ? findHeldLines({ text, segment, findings: [] })[0] : undefined,
      );
      const plan = planBatch({ texts: [text], layouts: [layout], held: [held], splitting: false });
      const answers = plan.pieces.map((piece) => answerOf({ text, piece, names: ["Maria Lopez"] }));

      const cleared = clearPlannedBatch({ texts: [text], layouts: [layout], plan, answers });

      expect(cleared).toMatchObject({
        texts: [`${heldText.replace("Maria", "[PERSON]")}\n[PERSON] called about her card`],
      });
    });
  });

  describe("given a sent line with a name and an emoji", () => {
    /** @scenario "The kept answer holds no text and lives a day" */
    it("keeps the line's findings in its own code points", () => {
      const text = `${line("😀 Please call Ana Silva about the plan")}\nshort`;
      const layouts = [layoutOf(text)];
      const plan = planBatch({ texts: [text], layouts, held: [[]], splitting: false });
      const answers = plan.pieces.map((piece) => answerOf({ text, piece, names: ["Ana Silva"] }));

      const cleared = clearPlannedBatch({ texts: [text], layouts, plan, answers });

      expect(plan.texts).toEqual([{ kind: "fresh" }]);
      expect(cleared).toMatchObject({
        lines: [
          {
            text: text.split("\n")[0],
            findings: [{ entity_type: "PERSON", start: 14, end: 23, score: 0.9 }],
          },
        ],
      });
    });
  });

  describe("given a line the model answered differently in two places of one batch", () => {
    /** @scenario "A line answered differently in two places of one batch keeps every finding" */
    it("keeps one answer with the findings of both places", () => {
      const name = { entity_type: "PERSON", start: 0, end: 3, score: 0.9 };
      const city = { entity_type: "LOCATION", start: 39, end: 44, score: 0.8 };
      const text = "Ana asked about the plan again today in Paris";
      const lines = [
        { text, findings: [name] },
        { text, findings: [city] },
        { text, findings: [name] },
        { text: "The same line answered alike in both places", findings: [] },
        { text: "The same line answered alike in both places", findings: [] },
      ];

      expect(unitedLineAnswers(lines)).toEqual([
        { text, findings: [name, city] },
        { text: "The same line answered alike in both places", findings: [] },
      ]);
    });
  });
});

describe("withoutNestedMarkers", () => {
  /** @scenario "A mask never lands on a redaction marker already in the text" */
  it("keeps a wrapped marker the text already held and unwraps one the model added", () => {
    const text = 'say "<[PERSON]>" to [PERSON]';
    const cleared = 'say "<[PERSON]>" to <[PERSON]>';

    expect(withoutNestedMarkers({ text, cleared })).toBe('say "<[PERSON]>" to [PERSON]');
  });

  it("keeps the wrapped marker at its own place when a plain one comes first", () => {
    const text = "say [PERSON] then <[PERSON]>";
    const cleared = "say <[PERSON]> then <[PERSON]>";

    expect(withoutNestedMarkers({ text, cleared })).toBe("say [PERSON] then <[PERSON]>");
  });
});
