/**
 * @vitest-environment node
 * Strict redaction sends only the lines the model has not answered in the last day (ADR-207 v13).
 * Spec: modules/data-privacy/specs/pii-line-answer-reuse.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryPiiPieceAnswerRepository } from "../../repositories/memory/memory.pii-piece-answer.repository.ts";
import {
  type KeptPieceAnswer,
  PiiPieceAnswerRepository,
} from "../../repositories/pii-piece-answer.repository.ts";
import { PII_LINE_ANSWER_TTL_MS } from "../../rules/pii-line-answers.rules.ts";
import { piiPieceAnswerKey } from "../../rules/pii-piece-answers.rules.ts";
import { PiiPieceAnswersService } from "../pii-piece-answers.service.ts";
import { presidioAnswer, setup } from "./pii-redaction-model.split-setup.fixture.ts";
import type { PlantedValue } from "./pii-redaction-split.fixture.ts";

const person = (value: string): PlantedValue => ({ value, entity: "PERSON", score: 0.9 });
const iban = (value: string): PlantedValue => ({ value, entity: "IBAN_CODE", score: 1 });

/** An agent's system prompt: 150 lines of instructions, one naming the team lead. */
const prompt = Array.from({ length: 150 }, (_, n) =>
  n === 40
    ? "Escalate disputed transactions to Ana Silva, the team lead on duty."
    : `Rule ${n}: classify the transaction by merchant category and keep the answer short.`,
).join("\n");

const systemInstructions = JSON.stringify([{ type: "text", content: prompt }]);

/** A message list holding the prompt inside a user message, after `before`. */
const messagesWith = ({ before, question }: { before: string; question: string }) =>
  JSON.stringify([{ role: "user", content: `${before}\n${prompt}\n${question}` }]);

/** Lets the answers a finished span keeps land. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Every piece the model was sent, whichever call carried it. */
function sentPieces(process: ReturnType<typeof setup>): string[] {
  return [...process.single.calls, ...process.splitModel.calls].flat();
}

/** A repository that records what is written and for how long. */
class RecordingPieceAnswerRepository extends PiiPieceAnswerRepository {
  readonly writes: { entries: readonly KeptPieceAnswer[]; ttlMs: number }[] = [];
  readonly #memory = MemoryPiiPieceAnswerRepository.create();

  findValues(input: { keys: readonly string[] }): Promise<KeptPieceAnswer[]> {
    return this.#memory.findValues(input);
  }

  setValues(input: { entries: readonly KeptPieceAnswer[]; ttlMs: number }): Promise<number> {
    this.writes.push(input);
    return this.#memory.setValues(input);
  }
}

/** A Redis that refuses every read and write. */
class DownPieceAnswerRepository extends PiiPieceAnswerRepository {
  findValues(): Promise<KeptPieceAnswer[]> {
    return Promise.reject(new Error("connection refused"));
  }
  setValues(): Promise<number> {
    return Promise.reject(new Error("connection refused"));
  }
}

/** A Redis that never answers a read. */
class HungPieceAnswerRepository extends PiiPieceAnswerRepository {
  findValues(): Promise<KeptPieceAnswer[]> {
    return new Promise(() => undefined);
  }
  setValues({ entries }: { entries: readonly KeptPieceAnswer[] }): Promise<number> {
    return Promise.resolve(entries.length);
  }
}

describe("given a span whose message list holds a long system prompt as escaped JSON lines", () => {
  const planted = [person("Ana Silva"), person("Maria Lopez"), iban("NL91ABNA0417164300")];
  const first = [
    systemInstructions,
    messagesWith({ before: "Classify:", question: "Card payment of 12 EUR to Maria Lopez." }),
  ];
  const second = [
    systemInstructions,
    messagesWith({
      before: "Earlier you classified three payments for this customer, now classify:",
      question: "Transfer of 20 EUR to NL91ABNA0417164300, reference rent.",
    }),
  ];

  describe("when the next span carries the same prompt at another place", () => {
    /** @scenario "A system prompt repeated at another place in the next span costs no model characters" */
    it("sends none of the prompt's lines again, only the new message", async () => {
      const process = setup({ planted, pieceAnswers: MemoryPiiPieceAnswerRepository.create() });
      const firstCleared = await process.clear(first, { recordKey: "trace-1:span-1" });
      await settled();
      const sentBefore = sentPieces(process).length;

      const secondCleared = await process.clear(second, { recordKey: "trace-2:span-1" });

      const secondSent = sentPieces(process).slice(sentBefore);
      const secondCharacters = secondSent.reduce((total, piece) => total + piece.length, 0);
      const batch = second.reduce((total, text) => total + text.length, 0);
      const promptLines = prompt.split("\n");
      expect(secondSent.some((piece) => promptLines.some((line) => piece.includes(line)))).toBe(
        false,
      );
      expect(secondCharacters).toBeLessThan(200);
      expect(secondCharacters / batch).toBeLessThan(0.01);
      for (const cleared of [...firstCleared, ...secondCleared]) {
        expect(cleared).not.toContain("Ana Silva");
        expect(cleared).not.toContain("Maria Lopez");
        expect(cleared).not.toContain("NL91ABNA0417164300");
      }
      expect(secondCleared[1]).toContain("now classify:");
      expect(process.priced.map((fact) => fact.characters)).toEqual([
        first.reduce((total, text) => total + text.length, 0),
        batch,
      ]);
      expect(process.presidioCalls()).toHaveLength(0);
    });
  });
});

describe("given a multi-line system prompt the model answered", () => {
  const planted = [person("Ana Silva")];
  const short = prompt.split("\n").slice(35, 60).join("\n");

  describe("when the same prompt comes again in another span", () => {
    /** @scenario "A text whose every line is held makes no call" */
    it("calls no model, marks the usage line held and prices the span", async () => {
      const process = setup({ planted, pieceAnswers: MemoryPiiPieceAnswerRepository.create() });
      const firstCleared = await process.clear([short]);
      await settled();

      const secondCleared = await process.clear([short]);

      expect(process.single.calls).toHaveLength(1);
      expect(secondCleared).toEqual(firstCleared);
      expect(firstCleared[0]).toContain("[PERSON]");
      expect(process.usage.at(-1)).toMatchObject({
        outcome: "held",
        held: 1,
        texts: 0,
        characters: 0,
      });
      expect(process.priced.map((fact) => fact.characters)).toEqual([short.length, short.length]);
    });
  });

  describe("when its answer is kept", () => {
    /** @scenario "The kept answer holds no text and lives a day" */
    it("writes keyed hashes and offsets only, for 24 hours", async () => {
      const repository = new RecordingPieceAnswerRepository();
      const process = setup({ planted, pieceAnswers: repository });

      await process.clear([short]);
      await settled();

      const [write] = repository.writes;
      expect(write?.ttlMs).toBe(PII_LINE_ANSWER_TTL_MS);
      expect(PII_LINE_ANSWER_TTL_MS).toBe(24 * 60 * 60_000);
      expect(write?.entries.length).toBe(short.split("\n").length);
      for (const { key, value } of write?.entries ?? []) {
        expect(key).toMatch(/^[0-9a-f]{64}$/);
        expect(value).not.toMatch(/Ana|Rule|transaction/);
      }
      expect(write?.entries.map((entry) => entry.value)).toContain('[["PERSON",34,43,0.9]]');
    });
  });
});

describe("given the kept answers cannot be read", () => {
  const planted = [person("Ana Silva")];
  const text = prompt.split("\n").slice(35, 60).join("\n");

  /** @scenario "Redis down or slow sends every line to the model" */
  it.each([
    ["down", () => new DownPieceAnswerRepository()],
    ["slow", () => new HungPieceAnswerRepository()],
  ])("sends every line to the model when Redis is %s", async (_, repository) => {
    const process = setup({ planted, pieceAnswers: repository() });

    const firstCleared = await process.clear([text]);
    const secondCleared = await process.clear([text]);

    expect(process.single.calls).toEqual([[text], [text]]);
    expect(secondCleared).toEqual(firstCleared);
    expect(firstCleared[0]).toContain("[PERSON]");
    expect(process.usage.map((line) => line.outcome)).toEqual(["ok", "ok"]);
  });
});

describe("given an escaped JSON message list of 8,000 characters or less", () => {
  const content = prompt.split("\n").slice(0, 30).join("\n");
  const text = JSON.stringify([{ role: "user", content }]);

  /** @scenario "Without a store for line answers, escaped JSON is sent whole" */
  it.each([
    [
      "no key pepper",
      () => setup({ pieceAnswers: MemoryPiiPieceAnswerRepository.create(), keyPepper: false }),
    ],
    ["a failed read", () => setup({ pieceAnswers: new DownPieceAnswerRepository() })],
    ["no store", () => setup({})],
  ])("sends it whole with %s", async (_, made) => {
    const process = made();

    await process.clear([text]);

    expect(text.length).toBeLessThanOrEqual(8_000);
    expect(text).toContain("\\n");
    expect(process.single.calls).toEqual([[text]]);
  });

  it("sends it by lines when line answers can be kept", async () => {
    const process = setup({ pieceAnswers: MemoryPiiPieceAnswerRepository.create() });

    await process.clear([text]);

    expect(process.single.calls[0]).not.toEqual([text]);
  });
});

describe("given a span whose call fails", () => {
  const text = prompt.split("\n").slice(0, 20).join("\n");

  /** @scenario "A failed span keeps no line" */
  it("keeps no line, so the next span sends every line", async () => {
    const repository = new RecordingPieceAnswerRepository();
    const process = setup({ pieceAnswers: repository, singleTurnOf: () => "fail" });
    process.presidio.answerWith(presidioAnswer(1));

    await process.clear([text]);
    await settled();
    process.presidio.answerWith(presidioAnswer(1));
    await process.clear([text]);
    await settled();

    expect(repository.writes).toEqual([]);
    expect(process.fallbacks.length).toBe(2);
  });
});

describe("given a text holding a base64 image, a hex digest and a name", () => {
  const image =
    "Umd2iCLuYk1I/OFexcp5y9YCy39MIVelFlVpkfIu+Me173sY0f9BxZNw77CFhlHUSpNsEbexRMSP4E3zxqPo2g";
  const digest = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
  const text = `{"image":"data:image/png;base64,${image}","sha":"${digest}","note":"Ana Silva paid"}`;

  /** @scenario "Base64, long hex runs and random tokens are never sent and never masked" */
  it("sends neither token and stores both as they were", async () => {
    const process = setup({
      planted: [person("Ana Silva")],
      pieceAnswers: MemoryPiiPieceAnswerRepository.create(),
    });

    const [cleared] = await process.clear([text]);

    const sent = sentPieces(process).join("\n");
    expect(sent).toContain("Ana Silva paid");
    expect(sent).not.toContain(image);
    expect(sent).not.toContain(digest);
    expect(cleared).toBe(text.replace("Ana Silva", "[PERSON]"));
  });
});

describe("given a line whose kept answer holds a name", () => {
  const scope = {
    projectId: "project-1",
    piiRedactionLevel: "STRICT" as const,
    entities: undefined,
  };
  const text = "Escalate disputed transactions to Ana Silva, the team lead on duty.";
  const name = { entity_type: "PERSON", start: 34, end: 43, score: 0.9 };
  const answers = (repository: PiiPieceAnswerRepository) =>
    PiiPieceAnswersService.create({
      repository,
      key: piiPieceAnswerKey("test-key-pepper"),
      model: "test-model",
      metrics: { pieceAnswers: () => void 0 },
    });

  describe("when the same line is answered clean in a later span", () => {
    /** @scenario "A clean answer never replaces a kept name" */
    it("still holds the name", async () => {
      const service = answers(MemoryPiiPieceAnswerRepository.create());
      await service.rememberLines({ scope, lines: [{ text, findings: [name] }], ttlMs: 60_000 });

      await service.rememberLines({ scope, lines: [{ text, findings: [] }], ttlMs: 60_000 });

      const [kept] = await service.recall({ scope, texts: [text] });
      expect(kept?.findings).toEqual([name]);
    });

    /** @scenario "A clean answer never replaces a kept name under the same field" */
    it("still holds the name under a listed field", async () => {
      const service = answers(MemoryPiiPieceAnswerRepository.create());
      const fieldScope = { ...scope, field: "user_name" };
      const short = "Ana Silva";
      const found = { ...name, start: 0, end: 9 };
      const line = (findings: (typeof found)[]) => [{ text: short, field: "user_name", findings }];
      await service.rememberLines({ scope: fieldScope, lines: line([found]), ttlMs: 60_000 });

      await service.rememberLines({ scope: fieldScope, lines: line([]), ttlMs: 60_000 });

      const [kept] = await service.recall({ scope: fieldScope, texts: [short] });
      expect(kept?.findings).toEqual([found]);
    });
  });

  describe("when its answer is written", () => {
    it("counts no hit or miss for the read that serves the write", async () => {
      const counted: string[] = [];
      const service = PiiPieceAnswersService.create({
        repository: MemoryPiiPieceAnswerRepository.create(),
        key: piiPieceAnswerKey("test-key-pepper"),
        model: "test-model",
        metrics: { pieceAnswers: (outcome) => counted.push(outcome) },
      });

      await service.rememberLines({ scope, lines: [{ text, findings: [name] }], ttlMs: 60_000 });

      expect(counted).not.toContain("hit");
      expect(counted).not.toContain("miss");
      expect(counted).toContain("kept");
    });
  });

  describe("when the kept answers cannot be read before the write", () => {
    it("writes nothing", async () => {
      const writes: KeptPieceAnswer[][] = [];
      class Unreadable extends PiiPieceAnswerRepository {
        findValues(): Promise<KeptPieceAnswer[]> {
          return Promise.reject(new Error("down"));
        }
        setValues({ entries }: { entries: readonly KeptPieceAnswer[] }): Promise<number> {
          writes.push([...entries]);
          return Promise.resolve(entries.length);
        }
      }

      await answers(new Unreadable()).rememberLines({
        scope,
        lines: [{ text, findings: [] }],
        ttlMs: 60_000,
      });

      expect(writes).toEqual([]);
    });
  });
});
