/**
 * The shipped judge's transport: what it retries, what it cuts, what it
 * refuses. Driven through undici's MockAgent, so the real request is built
 * and the real response handling runs; only the socket is replaced.
 * @see modules/instant-eval/specs/classifier.feature
 */

import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import {
  estimateJudgedTextTokens,
  estimateTokensFromBytes,
  INSTANT_EVAL_CLASSIFIER_LIMITS,
  InstantEvalClassifierUnavailableError,
  instantEvalQuestionTokens,
  instantEvalTextBudget,
  type InstantEvalQuestion,
} from "@langwatch/instant-eval-judge-contract";
import { createTestLogger } from "@langwatch/test-harness";
import { MockAgent } from "undici";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MemoryInstantEvalRateLimiter } from "../../__tests__/support/instant-eval-rate-limiter.test-fakes.ts";
import { INSTANT_EVAL_CLASSIFIER_BREAKER } from "../../rules/instant-eval-classifier-breaker.rules.ts";
import {
  HttpInstantEvalClassifierChannel,
  JEV_DEFAULT_BASE_URL,
} from "../http/http.instant-eval-classifier.channel.ts";
import type {
  InstantEvalClassifyRequest,
  InstantEvalPermit,
  InstantEvalRateLimiter,
} from "../instant-eval-classifier.channel.ts";

const QUESTION: InstantEvalQuestion = {
  id: "annoyed",
  kind: "boolean",
  instructions: "The customer sounds annoyed",
};

const ANSWER = {
  model: "jev-1.13.0",
  answers: { annoyed: { type: "noul", noul: 0.9 } },
  usage: { input_tokens: 120, output_tokens: 4 },
};

const TOO_LARGE = { detail: { error_type: "max_tokens_exceeded" } };

let agent: MockAgent;
let waits: number[];

function judge(
  limiter: InstantEvalRateLimiter = MemoryInstantEvalRateLimiter.create(),
  now?: () => number,
) {
  const channel = HttpInstantEvalClassifierChannel.create({
    apiKey: "test-key",
    dispatcher: agent,
    sleep: async (ms: number) => {
      waits.push(ms);
    },
    ...(now ? { now } : {}),
  });
  return {
    classify: (request: Omit<InstantEvalClassifyRequest, "limiter">, signal?: AbortSignal) =>
      channel.classify({ ...request, limiter }, signal),
  };
}

const endpoint = () => agent.get(JEV_DEFAULT_BASE_URL);

/** The request body the mock hands back, which is a string for every send here. */
const sentText = (body: unknown): string => (typeof body === "string" ? body : "");

beforeEach(() => {
  agent = new MockAgent();
  agent.disableNetConnect();
  waits = [];
});

afterEach(async () => {
  await agent.close();
});

describe("given a judge that answers", () => {
  describe("when a question is asked", () => {
    it("sends the key, the model and the question, and reads the verdict back", async () => {
      let sentBody = "";
      let sentAuthorization = "";
      endpoint()
        .intercept({ path: "/v1/systemone", method: "POST" })
        .reply(200, (options) => {
          sentBody = sentText(options.body);
          sentAuthorization = String(Object(options.headers).authorization);
          return ANSWER;
        });

      const judgement = await judge().classify({
        projectId: "project-1",
        text: "the customer wrote in again",
        questions: [QUESTION],
      });

      expect(sentAuthorization).toBe("Bearer test-key");
      expect(JSON.parse(sentBody)).toEqual({
        state: "the customer wrote in again",
        model: "jev-latest",
        questions: { annoyed: { type: "noul", instructions: "The customer sounds annoyed" } },
      });
      expect(judgement.verdicts).toEqual([{ questionId: "annoyed", probability: 0.9 }]);
      expect(judgement.inputTokens).toBe(120);
    });

    /** @scenario "A decision-model leg is billed for its output tokens too" */
    it("carries the output tokens the judge reports, for a routed leg's output price", async () => {
      endpoint().intercept({ path: "/v1/systemone", method: "POST" }).reply(200, ANSWER);

      const judgement = await judge().classify({
        projectId: "project-1",
        text: "the customer wrote in again",
        questions: [QUESTION],
      });

      expect(judgement.outputTokens).toBe(ANSWER.usage.output_tokens);
    });
  });
});

describe("given a judge that is rate limiting", () => {
  describe("when it asks for a wait it will honour", () => {
    /** @scenario "A rate-limited request waits the interval the classifier asked for" */
    it("waits that long and then gets its answer", async () => {
      endpoint()
        .intercept({ path: "/v1/systemone", method: "POST" })
        .reply(429, "", { headers: { "retry-after": "2" } });
      endpoint().intercept({ path: "/v1/systemone", method: "POST" }).reply(200, ANSWER);

      const judgement = await judge().classify({
        projectId: "project-1",
        text: "text",
        questions: [QUESTION],
      });

      expect(waits).toEqual([2_000]);
      expect(judgement.verdicts).toHaveLength(1);
    });
  });

  describe("when it asks for a wait past the cap", () => {
    /** @scenario "A Retry-After longer than the cap waits the cap instead" */
    it("waits the cap rather than the interval it was given", async () => {
      endpoint()
        .intercept({ path: "/v1/systemone", method: "POST" })
        .reply(429, "", { headers: { "retry-after": "300" } });
      endpoint().intercept({ path: "/v1/systemone", method: "POST" }).reply(200, ANSWER);

      await judge().classify({ projectId: "project-1", text: "text", questions: [QUESTION] });

      expect(waits).toEqual([30_000]);
    });
  });

  describe("when it never lets up", () => {
    /** @scenario "A request gives up after the fifth attempt" */
    it("tries five times and then skips the text", async () => {
      let attempts = 0;
      endpoint()
        .intercept({ path: "/v1/systemone", method: "POST" })
        .reply(429, () => {
          attempts += 1;
          return "";
        })
        .times(5);

      const judgement = await judge().classify({
        projectId: "project-1",
        text: "text",
        questions: [QUESTION],
      });

      expect(attempts).toBe(5);
      expect(judgement.skippedReason).toBe("classifier_rate_limited");
      expect(judgement.verdicts).toEqual([]);
    });
  });
});

describe("given a judge that keeps failing with no Retry-After", () => {
  describe("when every attempt answers 500", () => {
    /** @scenario "A failing request backs off longer on each attempt" */
    it("doubles the wait between attempts", async () => {
      endpoint()
        .intercept({ path: "/v1/systemone", method: "POST" })
        .reply(500, "upstream down")
        .times(5);

      const judgement = await judge().classify({
        projectId: "project-1",
        text: "text",
        questions: [QUESTION],
      });

      expect(waits).toEqual([1_000, 2_000, 4_000, 8_000]);
      expect(judgement.skippedReason).toBe("classifier_failed");
    });
  });
});

describe("given a judge whose answer body cannot be read", () => {
  /** @scenario "An answer whose body cannot be read is retried like a failed send" */
  it("retries a 200 that is not JSON, and reads the next answer", async () => {
    endpoint()
      .intercept({ path: "/v1/systemone", method: "POST" })
      .reply(200, "<html>proxy error</html>", { headers: { "content-type": "text/html" } });
    endpoint().intercept({ path: "/v1/systemone", method: "POST" }).reply(200, ANSWER);

    const judgement = await judge().classify({
      projectId: "project-1",
      text: "text",
      questions: [QUESTION],
    });

    expect(waits).toEqual([1_000]);
    expect(judgement.verdicts).toEqual([{ questionId: "annoyed", probability: 0.9 }]);
  });

  /** @scenario "An answer whose body cannot be read is retried like a failed send" */
  it("skips the row as failed when no attempt is readable", async () => {
    endpoint()
      .intercept({ path: "/v1/systemone", method: "POST" })
      .reply(200, "<html>proxy error</html>")
      .times(5);

    const judgement = await judge().classify({
      projectId: "project-1",
      text: "text",
      questions: [QUESTION],
    });

    expect(waits).toEqual([1_000, 2_000, 4_000, 8_000]);
    expect(judgement.skippedReason).toBe("classifier_failed");
  });
});

/** A real judge on loopback, so a body can be cut off mid-read; `answer` handles each send. */
async function loopbackJudge(answer: (res: ServerResponse, send: number) => void) {
  let sends = 0;
  const server: Server = createServer((req, res) => {
    req.resume();
    req.on("end", () => answer(res, ++sends));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const channel = HttpInstantEvalClassifierChannel.create({
    apiKey: "test-key",
    baseUrl: `http://127.0.0.1:${port}`,
    sleep: async (ms: number) => {
      waits.push(ms);
    },
  });
  const limiter = MemoryInstantEvalRateLimiter.create();
  return {
    classify: (signal?: AbortSignal, onUsageUnread?: () => void) =>
      channel.classify(
        {
          projectId: "project-1",
          text: "text",
          questions: [QUESTION],
          limiter,
          ...(onUsageUnread ? { onUsageUnread } : {}),
        },
        signal,
      ),
    sends: () => sends,
    close: async () => {
      await channel.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** Headers and half a body, then the socket is dropped. */
function cutOff(res: ServerResponse): void {
  res.writeHead(200, { "content-type": "application/json", "content-length": "500" });
  res.write('{"model":"jev","answ');
  setTimeout(() => res.socket?.destroy(), 20);
}

describe("given a caller that asks to be told when a usage is lost", () => {
  const answers = (body: unknown) => (res: ServerResponse) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };

  /** @scenario "A 200 whose usage was lost is told to the caller, once per send" */
  it.each([
    { name: "a cut-off answer, then a readable one", first: cutOff, told: 1 },
    { name: "an answer with no usage", first: answers({ ...ANSWER, usage: undefined }), told: 1 },
    {
      name: "an answer that says it read nothing",
      first: answers({ ...ANSWER, usage: { input_tokens: 0, output_tokens: 0 } }),
      told: 1,
    },
    { name: "an answer of another shape", first: answers({ detail: "ok" }), told: 1 },
    { name: "a readable answer", first: answers(ANSWER), told: 0 },
    {
      name: "a failed send, then a readable answer",
      first: (res: ServerResponse) => void res.writeHead(500).end(),
      told: 0,
    },
  ])("tells it $told times on $name", async ({ first, told }) => {
    const onUsageUnread = vi.fn();
    const judgeOnLoopback = await loopbackJudge((res, send) =>
      send === 1 ? first(res) : answers(ANSWER)(res),
    );
    try {
      await judgeOnLoopback.classify(undefined, onUsageUnread).catch(() => undefined);

      expect(onUsageUnread).toHaveBeenCalledTimes(told);
    } finally {
      await judgeOnLoopback.close();
    }
  });

  /** @scenario "A 200 whose usage was lost is told to the caller, once per send" */
  it("tells it when the caller stops during the read", async () => {
    const stop = new AbortController();
    const onUsageUnread = vi.fn();
    const judgeOnLoopback = await loopbackJudge((res) => {
      res.writeHead(200, { "content-type": "application/json", "content-length": "500" });
      res.write('{"model":"jev","answ', () => setTimeout(() => stop.abort(), 20));
    });
    try {
      await expect(judgeOnLoopback.classify(stop.signal, onUsageUnread)).rejects.toBeDefined();

      expect(onUsageUnread).toHaveBeenCalledOnce();
    } finally {
      await judgeOnLoopback.close();
    }
  });
});

describe("given a judge whose answer body is cut off", () => {
  /** @scenario "An answer whose body cannot be read is retried like a failed send" */
  it("retries the cut-off send, and reads the next answer", async () => {
    const judgeOnLoopback = await loopbackJudge((res, send) => {
      if (send === 1) return cutOff(res);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(ANSWER));
    });
    try {
      const judgement = await judgeOnLoopback.classify();

      expect(judgeOnLoopback.sends()).toBe(2);
      expect(waits).toEqual([1_000]);
      expect(judgement.verdicts).toEqual([{ questionId: "annoyed", probability: 0.9 }]);
    } finally {
      await judgeOnLoopback.close();
    }
  });

  /** @scenario "An answer whose body cannot be read is retried like a failed send" */
  it("rethrows a caller's stop during the read instead of retrying it", async () => {
    const stop = new AbortController();
    const judgeOnLoopback = await loopbackJudge((res) => {
      res.writeHead(200, { "content-type": "application/json", "content-length": "500" });
      res.write('{"model":"jev","answ', () => setTimeout(() => stop.abort(), 20));
    });
    try {
      await expect(judgeOnLoopback.classify(stop.signal)).rejects.toBeDefined();

      expect(judgeOnLoopback.sends()).toBe(1);
      expect(waits).toEqual([]);
    } finally {
      await judgeOnLoopback.close();
    }
  });
});

describe("given a judge that is down for every send", () => {
  const TEXTS = 5;

  function judgeAt(clock: { now: number }) {
    const { classify } = judge(undefined, () => clock.now);
    return (text: string, signal?: AbortSignal) =>
      classify({ projectId: "project-1", text, questions: [QUESTION] }, signal);
  }

  describe("when texts are classified one after another", () => {
    /** @scenario "A classifier failing on every send stops being sent to until a probe is answered" */
    it("stops sending after sixteen failed sends, still waiting and skipping", async () => {
      let sends = 0;
      endpoint()
        .intercept({ path: "/v1/systemone", method: "POST" })
        .reply(500, () => {
          sends += 1;
          return "upstream down";
        })
        .persist();
      const classify = judgeAt({ now: 0 });

      const judgements = [];
      for (let i = 0; i < TEXTS; i++) {
        waits = [];
        judgements.push(await classify(`text ${i}`));
      }

      expect(sends).toBe(16);
      expect(judgements.map((judgement) => judgement.skippedReason)).toEqual(
        Array.from({ length: TEXTS }, () => "classifier_failed"),
      );
      expect(waits).toEqual([1_000, 2_000, 4_000, 8_000]);
    });
  });

  describe("when a probe is answered after the interval", () => {
    /** @scenario "An answered probe lets every text be sent again" */
    it("sends one probe, then sends every text normally again", async () => {
      endpoint()
        .intercept({ path: "/v1/systemone", method: "POST" })
        .reply(500, "upstream down")
        .times(16);
      const clock = { now: 0 };
      const classify = judgeAt(clock);
      for (let i = 0; i < 4; i++) await classify(`text ${i}`);

      clock.now = 10_000;
      let sends = 0;
      endpoint()
        .intercept({ path: "/v1/systemone", method: "POST" })
        .reply(200, () => {
          sends += 1;
          return ANSWER;
        })
        .times(2);

      const probe = await classify("probe");
      const next = await classify("next");

      expect(sends).toBe(2);
      expect(probe.verdicts).toHaveLength(1);
      expect(next.verdicts).toHaveLength(1);
    });
  });

  describe("when the probe is refused as too large", () => {
    /** @scenario "A probe refused as too large lets every text be sent again" */
    it("sends the cut text, then every text normally again", async () => {
      endpoint()
        .intercept({ path: "/v1/systemone", method: "POST" })
        .reply(500, "upstream down")
        .times(16);
      const clock = { now: 0 };
      const classify = judgeAt(clock);
      for (let i = 0; i < 4; i++) await classify(`text ${i}`);

      clock.now = 10_000;
      let sends = 0;
      endpoint()
        .intercept({ path: "/v1/systemone", method: "POST" })
        .reply(400, () => {
          sends += 1;
          return TOO_LARGE;
        });
      endpoint()
        .intercept({ path: "/v1/systemone", method: "POST" })
        .reply(200, () => {
          sends += 1;
          return ANSWER;
        })
        .times(2);

      const probe = await classify("probe ".repeat(100));
      const next = await classify("next");

      expect(sends).toBe(3);
      expect(probe.verdicts).toHaveLength(1);
      expect(next.verdicts).toHaveLength(1);
    });
  });

  describe("when the probe is cancelled", () => {
    /** @scenario "A cancelled probe does not stop the next one" */
    it("sends the next probe once the interval has passed again", async () => {
      endpoint()
        .intercept({ path: "/v1/systemone", method: "POST" })
        .reply(500, "upstream down")
        .times(16);
      const clock = { now: 0 };
      const classify = judgeAt(clock);
      for (let i = 0; i < 4; i++) await classify(`text ${i}`);

      clock.now = 10_000;
      await expect(classify("probe", AbortSignal.abort())).rejects.toMatchObject({
        name: "AbortError",
      });

      clock.now = 20_000;
      let sends = 0;
      endpoint()
        .intercept({ path: "/v1/systemone", method: "POST" })
        .reply(200, () => {
          sends += 1;
          return ANSWER;
        });
      const next = await classify("next probe");

      expect(sends).toBe(1);
      expect(next.verdicts).toHaveLength(1);
    });
  });

  describe("when a text is held back while a slow probe is unanswered", () => {
    /** @scenario "A text held behind a slow probe is sent once the probe is answered" */
    it("keeps its attempts and is sent once the probe is answered", async () => {
      const clock = { now: 0 };
      const channel = HttpInstantEvalClassifierChannel.create({
        apiKey: "test-key",
        dispatcher: agent,
        // Yields to the timers, so the slow probe can answer while the held text waits.
        sleep: (ms: number) => {
          waits.push(ms);
          return new Promise((resolve) => setTimeout(resolve, 1));
        },
        now: () => clock.now,
      });
      const classify = (text: string) =>
        channel.classify({
          projectId: "project-1",
          text,
          questions: [QUESTION],
          limiter: MemoryInstantEvalRateLimiter.create(),
        });
      endpoint()
        .intercept({ path: "/v1/systemone", method: "POST" })
        .reply(500, "upstream down")
        .times(16);
      for (let i = 0; i < 4; i++) await classify(`text ${i}`);

      clock.now = 10_000;
      waits = [];
      let sends = 0;
      endpoint()
        .intercept({ path: "/v1/systemone", method: "POST" })
        .reply(200, () => {
          sends += 1;
          return ANSWER;
        })
        .delay(50)
        .times(2);

      const probe = classify("probe");
      const held = await classify("held");

      expect((await probe).verdicts).toHaveLength(1);
      expect(held.verdicts).toHaveLength(1);
      expect(sends).toBe(2);
      expect(waits.length).toBeGreaterThan(4);
    });
  });

  describe("when a text is held back behind a probe that never settles", () => {
    /** @scenario "A text held behind a probe that never settles still gives up" */
    it("spends an attempt on each held-back turn and skips the text", async () => {
      const clock = { now: 0 };
      let isProbeStuck = false;
      const limiter: InstantEvalRateLimiter = {
        acquire: () => (isProbeStuck ? new Promise<void>(() => {}) : Promise.resolve()),
      };
      const channel = HttpInstantEvalClassifierChannel.create({
        apiKey: "test-key",
        dispatcher: agent,
        sleep: async (ms: number) => {
          waits.push(ms);
          if (waits.length > 20) throw new Error("held back forever");
        },
        now: () => clock.now,
      });
      const classify = (text: string) =>
        channel.classify({ projectId: "project-1", text, questions: [QUESTION], limiter });
      let sends = 0;
      endpoint()
        .intercept({ path: "/v1/systemone", method: "POST" })
        .reply(500, () => {
          sends += 1;
          return "upstream down";
        })
        .persist();
      for (let i = 0; i < 4; i++) await classify(`text ${i}`);

      clock.now = 10_000;
      isProbeStuck = true;
      void classify("probe");
      const { probeAnsweredWithinMs } = INSTANT_EVAL_CLASSIFIER_BREAKER;
      clock.now = 10_000 + probeAnsweredWithinMs;
      waits = [];

      const held = await classify("held");

      expect(held.skippedReason).toBe("classifier_failed");
      expect(waits).toEqual([1_000, 2_000, 4_000, 8_000]);
      expect(sends).toBe(16);
    });
  });

  describe("when a caller whose sends do not count toward the breaker keeps failing", () => {
    let sends: number;
    let classify: ReturnType<typeof judge>["classify"];

    beforeEach(() => {
      sends = 0;
      endpoint()
        .intercept({ path: "/v1/systemone", method: "POST" })
        .reply(500, () => {
          sends += 1;
          return "upstream down";
        })
        .persist();
      classify = judge(undefined, () => 0).classify;
    });

    /** @scenario "Sends that do not count toward the breaker never stop sends" */
    it("never stops sending, for that caller or any other", async () => {
      for (let i = 0; i < TEXTS; i++) {
        await classify({
          projectId: "platform:signup.screening",
          text: `sign-up ${i}`,
          questions: [QUESTION],
          countsTowardBreaker: false,
        });
      }
      const before = sends;
      await classify({ projectId: "project-1", text: "customer text", questions: [QUESTION] });

      expect(before).toBe(TEXTS * 5);
      expect(sends).toBe(before + 5);
    });

    /** @scenario "Sends that do not count toward the breaker never stop sends" */
    it("holds that caller's texts back while other callers have opened the breaker", async () => {
      for (let i = 0; i < 4; i++) {
        await classify({ projectId: "project-1", text: `text ${i}`, questions: [QUESTION] });
      }
      const opened = sends;

      const judgement = await classify({
        projectId: "platform:signup.screening",
        text: "sign-up",
        questions: [QUESTION],
        countsTowardBreaker: false,
      });

      expect(opened).toBe(16);
      expect(sends).toBe(opened);
      expect(judgement.skippedReason).toBe("classifier_failed");
    });
  });

  describe("when one text fails all five of its sends", () => {
    /** @scenario "One text failing on every attempt does not stop the others" */
    it("still sends the next text", async () => {
      endpoint()
        .intercept({ path: "/v1/systemone", method: "POST" })
        .reply(500, "upstream down")
        .times(5);
      endpoint().intercept({ path: "/v1/systemone", method: "POST" }).reply(200, ANSWER);
      const classify = judgeAt({ now: 0 });

      const failed = await classify("text 1");
      const answered = await classify("text 2");

      expect(failed.skippedReason).toBe("classifier_failed");
      expect(answered.verdicts).toHaveLength(1);
    });
  });
});

describe("given a judge that rate limits or refuses every send", () => {
  function judgeAtZero() {
    const { classify } = judge(undefined, () => 0);
    return (text: string) => classify({ projectId: "project-1", text, questions: [QUESTION] });
  }

  describe.each([429, 529])("when every send is answered %i", (status) => {
    /** @scenario "Rate limits and permanent refusals never stop sends" */
    it("keeps sending every attempt of every text", async () => {
      let sends = 0;
      endpoint()
        .intercept({ path: "/v1/systemone", method: "POST" })
        .reply(status, () => {
          sends += 1;
          return "";
        })
        .persist();
      const classify = judgeAtZero();

      for (let i = 0; i < 5; i++) await classify(`text ${i}`);

      expect(sends).toBe(25);
    });
  });

  describe("when every send is refused with 401", () => {
    /** @scenario "Rate limits and permanent refusals never stop sends" */
    it("keeps sending every text", async () => {
      let sends = 0;
      endpoint()
        .intercept({ path: "/v1/systemone", method: "POST" })
        .reply(401, () => {
          sends += 1;
          return { detail: "unauthorized" };
        })
        .persist();
      const classify = judgeAtZero();

      for (let i = 0; i < 20; i++) {
        await expect(classify(`text ${i}`)).rejects.toBeInstanceOf(
          InstantEvalClassifierUnavailableError,
        );
      }

      expect(sends).toBe(20);
    });
  });
});

describe("given a judge that answers with an error status", () => {
  async function loggedFor(status: number) {
    endpoint().intercept({ path: "/v1/systemone", method: "POST" }).reply(status, "").persist();
    const { logger, lines } = createTestLogger();
    const channel = HttpInstantEvalClassifierChannel.create({
      apiKey: "test-key",
      dispatcher: agent,
      sleep: async () => {},
      logger,
    });
    await channel
      .classify({
        projectId: "project-1",
        text: "hello",
        questions: [QUESTION],
        limiter: MemoryInstantEvalRateLimiter.create(),
      })
      .catch(() => undefined);
    return lines.map(({ level, msg, provider, status: loggedStatus, ...rest }) => ({
      level,
      msg,
      provider,
      status: loggedStatus,
      other: Object.keys(rest).filter((key) => !["time", "pid", "hostname"].includes(key)),
    }));
  }

  describe.each([401, 402, 403])("when it refuses LangWatch's own key with %i", (status) => {
    /** @scenario "A refusal of LangWatch's own classifier key is logged for the operator" */
    it("logs the provider and the status, and nothing of the answer", async () => {
      expect(await loggedFor(status)).toEqual([
        { level: 50, msg: "TypeSafe refused our own key", provider: "typesafe", status, other: [] },
      ]);
    });
  });

  describe.each([400, 429, 500])("when it answers %i", (status) => {
    /** @scenario "A refusal of LangWatch's own classifier key is logged for the operator" */
    it("does not call it a refused key", async () => {
      expect(await loggedFor(status)).toEqual([]);
    });
  });
});

describe("given a limiter that records what each permit asks for", () => {
  describe("when a text is classified", () => {
    /** @scenario "A classification takes its estimated tokens from one bucket shared by every pod" */
    it("takes the tokens the request will really carry, not the generic estimate", async () => {
      const permits: InstantEvalPermit[] = [];
      const limiter: InstantEvalRateLimiter = {
        acquire: async (permit) => {
          permits.push(permit);
        },
      };
      endpoint().intercept({ path: "/v1/systemone", method: "POST" }).reply(200, ANSWER);
      const text = "User: where is my order\nAssistant: let me check\n".repeat(40);

      await judge(limiter).classify({ projectId: "project-1", text, questions: [QUESTION] });

      const expected = estimateJudgedTextTokens({ text }) + instantEvalQuestionTokens([QUESTION]);

      expect(permits).toEqual([{ tokens: expected, tenantId: "project-1" }]);
      expect(expected).toBeGreaterThan(
        estimateTokensFromBytes(text) + instantEvalQuestionTokens([QUESTION]),
      );
    });
  });
});

describe("given a text the judge refuses as too large", () => {
  describe("when it is refused once", () => {
    /** @scenario "A text the classifier refuses as too large is cut once and retried" */
    it("sends it again at three quarters of its length, keeping both ends", async () => {
      const sent: string[] = [];
      endpoint()
        .intercept({ path: "/v1/systemone", method: "POST" })
        .reply(400, (options) => {
          sent.push(JSON.parse(sentText(options.body)).state);
          return TOO_LARGE;
        });
      endpoint()
        .intercept({ path: "/v1/systemone", method: "POST" })
        .reply(200, (options) => {
          sent.push(JSON.parse(sentText(options.body)).state);
          return ANSWER;
        });

      const judgement = await judge().classify({
        projectId: "project-1",
        text: `OPENING ${"x".repeat(385)} ENDING`,
        questions: [QUESTION],
      });

      expect(sent.map((text) => text.length)).toEqual([400, expect.any(Number)]);
      expect(sent[1]!.length).toBeLessThan(400);
      expect(sent[1]!.length).toBeLessThanOrEqual(300);
      expect(sent[1]!.startsWith("OPENING")).toBe(true);
      expect(sent[1]!.endsWith("ENDING")).toBe(true);
      expect(judgement.verdicts).toHaveLength(1);
      expect(judgement.isTextTruncated).toBe(true);
    });

    /** @scenario "A too-large text retried smaller is billed for the attempt that answered" */
    it("carries the input tokens of the answered attempt alone", async () => {
      endpoint()
        .intercept({ path: "/v1/systemone", method: "POST" })
        .reply(400, { ...TOO_LARGE, usage: { input_tokens: 900, output_tokens: 0 } });
      endpoint().intercept({ path: "/v1/systemone", method: "POST" }).reply(200, ANSWER);

      const judgement = await judge().classify({
        projectId: "project-1",
        text: "x".repeat(400),
        questions: [QUESTION],
      });

      expect(judgement.inputTokens).toBe(ANSWER.usage.input_tokens);
    });
  });

  describe("when it is refused twice", () => {
    /** @scenario "A text refused twice as too large is skipped rather than cut again" */
    it("skips the text rather than cutting it a second time", async () => {
      endpoint()
        .intercept({ path: "/v1/systemone", method: "POST" })
        .reply(400, TOO_LARGE)
        .times(2);

      const judgement = await judge().classify({
        projectId: "project-1",
        text: "x".repeat(400),
        questions: [QUESTION],
      });

      expect(judgement.skippedReason).toBe("classifier_input_too_large");
    });
  });
});

/**
 * A support transcript as the extraction functions render it: turn headings,
 * prose, and tool calls with JSON arguments and results. About 250 KB.
 */
function longSupportTranscript(): string {
  const turns: string[] = ["## User (2026-09-20T10:00:00.000Z)\nI want a refund for order 1234."];
  for (let i = 0; i < 700; i++) {
    turns.push(
      `## Assistant (2026-09-20T10:${String(i % 60).padStart(2, "0")}:00.000Z)\n` +
        `Let me check order ${1000 + i} for you.\n\n### Tool call search_orders\n` +
        "```json\n" +
        JSON.stringify({ order_id: 1000 + i, include: ["lines", "payments", "refunds"] }) +
        "\n```\n\n### Tool result\n```json\n" +
        JSON.stringify({
          id: 1000 + i,
          status: "processing",
          lines: [{ sku: `SKU-${i}-A`, qty: 1, price_cents: 1999 }],
          payments: [{ id: `pay_${i}`, amount_cents: 1999, method: "card" }],
        }) +
        "\n```",
    );
  }
  turns.push(
    "## Assistant (2026-09-20T11:00:00.000Z)\nYour refund for order 1234 was issued today.",
  );
  return turns.join("\n\n");
}

/**
 * A judge that counts the state at `bytesPerToken` and refuses it past the
 * state cap less the questions, as the live API does.
 */
function judgeCountingAt(bytesPerToken: number, sent: string[]) {
  const capBytes =
    (INSTANT_EVAL_CLASSIFIER_LIMITS.stateTokens - instantEvalQuestionTokens([QUESTION])) *
    bytesPerToken;
  for (let send = 0; send < 3; send++) {
    endpoint()
      .intercept({ path: "/v1/systemone", method: "POST" })
      .reply((options) => {
        const state: string = JSON.parse(sentText(options.body)).state;
        sent.push(state);
        const fits = new TextEncoder().encode(state).length <= capBytes;
        const data: object = fits ? ANSWER : TOO_LARGE;
        return { statusCode: fits ? 200 : 400, data };
      });
  }
}

describe("given a long transcript that tokenises densely", () => {
  describe("when it is judged at the densest measured ratio", () => {
    /** @scenario "A long transcript that tokenises densely is judged on the first send" */
    it("fits on the first send and marks the row truncated", async () => {
      const sent: string[] = [];
      judgeCountingAt(INSTANT_EVAL_CLASSIFIER_LIMITS.fitBytesPerInputToken, sent);
      const transcript = longSupportTranscript();

      const judgement = await judge().classify({
        projectId: "project-1",
        text: transcript,
        questions: [QUESTION],
      });

      expect(new TextEncoder().encode(transcript).length).toBeGreaterThan(200_000);
      expect(sent).toHaveLength(1);
      expect(judgement.skippedReason).toBeUndefined();
      expect(judgement.verdicts).toHaveLength(1);
      expect(judgement.isTextTruncated).toBe(true);
      expect(sent[0]!.endsWith("Your refund for order 1234 was issued today.")).toBe(true);
    });
  });

  describe("when the judge counts it denser than any measured ratio", () => {
    /** @scenario "The too-large retry cuts enough for a text denser than any measured" */
    it("is refused once, then the retry fits and the verdict comes back", async () => {
      const sent: string[] = [];
      judgeCountingAt(1.7, sent);

      const judgement = await judge().classify({
        projectId: "project-1",
        text: longSupportTranscript(),
        questions: [QUESTION],
      });

      expect(sent).toHaveLength(2);
      expect(judgement.skippedReason).toBeUndefined();
      expect(judgement.verdicts).toHaveLength(1);
      expect(judgement.isTextTruncated).toBe(true);
    });
  });
});

describe("given a judge that refuses the credential", () => {
  describe("when a question is asked", () => {
    /** @scenario "A refusal that is not retryable is not retried" */
    it("gives up at once and reports the judge as unavailable", async () => {
      let attempts = 0;
      endpoint()
        .intercept({ path: "/v1/systemone", method: "POST" })
        .reply(401, () => {
          attempts += 1;
          return { detail: "unauthorized" };
        });

      await expect(
        judge().classify({ projectId: "project-1", text: "text", questions: [QUESTION] }),
      ).rejects.toBeInstanceOf(InstantEvalClassifierUnavailableError);
      expect(attempts).toBe(1);
    });
  });
});

describe("given an unbounded conversation larger than the judge takes", () => {
  describe("when it is judged", () => {
    /** @scenario "An unbounded conversation past the judge's state cap is cut to the budget and marked truncated" */
    it("cuts it to the budget, answers, and marks the row truncated", async () => {
      const conversation = "a".repeat(400_000);
      let sentState = "";
      endpoint()
        .intercept({ path: "/v1/systemone", method: "POST" })
        .reply(200, (options) => {
          sentState = JSON.parse(sentText(options.body)).state;
          return ANSWER;
        });

      const judgement = await judge().classify({
        projectId: "project-under-test",
        text: conversation,
        questions: [QUESTION],
      });

      expect(judgement.skippedReason).toBeUndefined();
      expect(judgement.verdicts).toHaveLength(1);
      expect(judgement.isTextTruncated).toBe(true);
      expect(sentState.length).toBeLessThan(conversation.length);
      expect(estimateTokensFromBytes(sentState)).toBeLessThanOrEqual(
        instantEvalTextBudget({ questions: [QUESTION] }),
      );
    });

    /** @scenario "A conversation inside the judge's state cap is sent whole and not marked truncated" */
    it("sends a conversation inside the cap whole", async () => {
      const conversation = "a".repeat(1_000);
      let sentState = "";
      endpoint()
        .intercept({ path: "/v1/systemone", method: "POST" })
        .reply(200, (options) => {
          sentState = JSON.parse(sentText(options.body)).state;
          return ANSWER;
        });

      const judgement = await judge().classify({
        projectId: "project-under-test",
        text: conversation,
        questions: [QUESTION],
      });

      expect(judgement.isTextTruncated).toBe(false);
      expect(sentState).toBe(conversation);
    });
  });
});

describe("given a judgement read from a text that was cut", () => {
  /** @scenario "A judgement read from a cut text carries the size before and after the cut" */
  it("carries the caller's text size and the size of the last text sent, after a retry cut", async () => {
    const sent: string[] = [];
    endpoint()
      .intercept({ path: "/v1/systemone", method: "POST" })
      .reply(400, (options) => {
        sent.push(JSON.parse(sentText(options.body)).state);
        return TOO_LARGE;
      });
    endpoint()
      .intercept({ path: "/v1/systemone", method: "POST" })
      .reply(200, (options) => {
        sent.push(JSON.parse(sentText(options.body)).state);
        return ANSWER;
      });
    const text = `OPENING ${"x".repeat(385)} ENDING`;

    const judgement = await judge().classify({
      projectId: "project-1",
      text,
      questions: [QUESTION],
    });

    expect(judgement.textFitting).toEqual({
      originalTokens: estimateJudgedTextTokens({ text }),
      fittedTokens: estimateJudgedTextTokens({ text: sent[1]! }),
    });
    expect(judgement.textFitting!.fittedTokens).toBeLessThan(judgement.textFitting!.originalTokens);
  });

  /** @scenario "A judgement read from a cut text carries the size before and after the cut" */
  it("carries the sizes of a text cut to the budget before the first send", async () => {
    const text = "a".repeat(400_000);
    let sentState = "";
    endpoint()
      .intercept({ path: "/v1/systemone", method: "POST" })
      .reply(200, (options) => {
        sentState = JSON.parse(sentText(options.body)).state;
        return ANSWER;
      });

    const judgement = await judge().classify({
      projectId: "project-1",
      text,
      questions: [QUESTION],
    });

    expect(judgement.textFitting).toEqual({
      originalTokens: estimateJudgedTextTokens({ text }),
      fittedTokens: estimateJudgedTextTokens({ text: sentState }),
    });
  });

  /** @scenario "A judgement read from a cut text carries the size before and after the cut" */
  it("carries no sizes for a text sent whole, or for a text refused twice", async () => {
    endpoint().intercept({ path: "/v1/systemone", method: "POST" }).reply(200, ANSWER);
    const whole = await judge().classify({
      projectId: "project-1",
      text: "short",
      questions: [QUESTION],
    });
    endpoint().intercept({ path: "/v1/systemone", method: "POST" }).reply(400, TOO_LARGE).times(2);
    const refused = await judge().classify({
      projectId: "project-1",
      text: "x".repeat(400),
      questions: [QUESTION],
    });

    expect(whole).not.toHaveProperty("textFitting");
    expect(refused.skippedReason).toBe("classifier_input_too_large");
    expect(refused).not.toHaveProperty("textFitting");
  });
});
