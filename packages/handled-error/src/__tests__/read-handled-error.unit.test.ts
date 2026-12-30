import {
  handledShapeFromSerialized,
  readAuthoredMessage,
  readErrorTraceId,
  readHandledError,
  safeProse,
} from "@langwatch/handled-error/read-handled-error";
/**
 * `readHandledError` sits on untrusted input: a rolling deploy, an older server, or a
 * Go service can all hand it a payload it wasn't written for, and none of those may
 * take a render down with them.
 */
import { describe, expect, it } from "vitest";

const trpcError = (error: unknown, traceId?: string) => ({
  data: { error, ...(traceId ? { traceId } : {}) },
});

describe("readHandledError", () => {
  describe("given a well-formed handled payload", () => {
    it("lifts every field the UI renders", () => {
      const result = readHandledError(
        trpcError({
          code: "trace_not_found",
          httpStatus: 404,
          fault: "customer",
          retryable: true,
          meta: { traceId: "abc" },
          tips: ["Check the trace id"],
          docsUrl: "https://langwatch.ai/docs/platform/data-retention",
          traceId: "4bf92f",
          reasons: [{ code: "unknown", kind: "unknown" }],
        }),
      );

      expect(result).toMatchObject({
        code: "trace_not_found",
        httpStatus: 404,
        fault: "customer",
        retryable: true,
        tips: ["Check the trace id"],
        traceId: "4bf92f",
      });
      expect(result?.reasons).toHaveLength(1);
      expect(result?.reasons[0]?.retryable).toBe(false);
    });
  });

  describe("given a payload from an older server", () => {
    /** @scenario "A client resolves a handled error from either discriminant field" */
    it("resolves the discriminant from the deprecated kind alias", () => {
      const result = readHandledError(trpcError({ kind: "project_not_found", httpStatus: 404 }));

      expect(result?.code).toBe("project_not_found");
    });

    it("accepts a presumed platform fault as itself", () => {
      const result = readHandledError(
        trpcError({ code: "upstream_unavailable", httpStatus: 503, fault: "presumed_platform" }),
      );

      expect(result?.fault).toBe("presumed_platform");
    });

    it("defaults missing fault and retryability, matching the server", () => {
      const result = readHandledError(trpcError({ code: "project_not_found", httpStatus: 404 }));

      expect(result?.fault).toBe("customer");
      expect(result?.retryable).toBe(false);
    });
  });

  describe("given a malformed payload", () => {
    it.each([
      ["no payload at all", {}],
      ["a null payload", trpcError(null)],
      ["a string payload", trpcError("boom")],
      ["no discriminant", trpcError({ httpStatus: 404 })],
      ["no httpStatus", trpcError({ code: "trace_not_found" })],
      ["a non-numeric httpStatus", trpcError({ code: "x", httpStatus: "404" })],
      ["top-level null", null],
      ["top-level absence", void 0],
      ["a top-level string", "boom"],
      ["a top-level number", 42],
      ["a top-level array", [1, 2, 3]],
      ["a top-level boolean", false],
    ])("returns null for %s", (_label, error) => {
      expect(readHandledError(error)).toBeNull();
    });

    it("survives fields of entirely the wrong type", () => {
      const result = readHandledError(
        trpcError({
          code: "trace_not_found",
          httpStatus: 404,
          meta: "not an object",
          tips: "not an array",
          fault: "not a fault",
          docsUrl: 42,
          reasons: null,
        }),
      );

      expect(result).toMatchObject({
        meta: {},
        tips: [],
        fault: "customer",
        retryable: false,
        docsUrl: undefined,
        reasons: [],
      });
    });

    it("drops non-string entries from tips rather than rendering them", () => {
      const result = readHandledError(
        trpcError({
          code: "trace_not_found",
          httpStatus: 404,
          tips: ["keep this", 42, null, { nope: true }],
        }),
      );

      expect(result?.tips).toEqual(["keep this"]);
    });

    /**
     * Tips ride the same relay path `meta.message` is clamped for — a Go service parses
     * them off an upstream response body — so an upstream that answers with an essay
     * must not get to render an essay inside our own error chrome.
     */
    it("caps how many tips an upstream can put on screen", () => {
      const result = readHandledError(
        trpcError({
          code: "trace_not_found",
          httpStatus: 404,
          tips: ["one", "two", "three", "four", "five", "six"],
        }),
      );

      // The exact array, not a length bound: `toBeLessThanOrEqual(4)` also
      // passes for zero, so "the cap works" and "every tip was thrown away"
      // were the same result.
      expect(result?.tips).toEqual(["one", "two", "three", "four"]);
    });

    it("clamps a tip that runs to a paragraph", () => {
      const result = readHandledError(
        trpcError({
          code: "trace_not_found",
          httpStatus: 404,
          tips: ["x".repeat(5000)],
        }),
      );

      const clamped = result?.tips[0];
      expect(typeof clamped).toBe("string");
      expect(clamped?.length).toBeLessThan(250);
    });
  });

  describe("given a docs link", () => {
    it("keeps one on our own docs origin", () => {
      const result = readHandledError(
        trpcError({
          code: "trace_not_found",
          httpStatus: 404,
          docsUrl: "https://langwatch.ai/docs/platform/data-retention",
        }),
      );

      expect(result?.docsUrl).toBe("https://langwatch.ai/docs/platform/data-retention");
    });

    it("still accepts a link on the former docs host, which redirects to the canonical one", () => {
      const result = readHandledError(
        trpcError({
          code: "trace_not_found",
          httpStatus: 404,
          docsUrl: "https://docs.langwatch.ai/platform/data-retention",
        }),
      );

      expect(result?.docsUrl).toBe("https://docs.langwatch.ai/platform/data-retention");
    });

    /**
     * https alone was not enough.
     */
    it.each([
      ["another origin entirely", "https://docs.evil.example/langwatch"],
      ["a lookalike host", "https://docs.langwatch.ai.evil.example/errors"],
      ["a javascript: url", "javascript:alert(document.cookie)"],
      ["plain http on the right host", "http://docs.langwatch.ai/errors"],
      ["a relative path", "/errors/query-timeout"],
    ])("refuses %s", (_label, docsUrl) => {
      const result = readHandledError(
        trpcError({ code: "trace_not_found", httpStatus: 404, docsUrl }),
      );

      expect(result?.docsUrl).toBeUndefined();
    });

    /**
     * Docs origin validated in separate tests for dev client and resolver.
     * See `readHandledError.docsOrigin.unit.test.ts` and `docs-url.unit.test.ts`.
     */
  });

  describe("given a handled error from a REST route", () => {
    /**
     * Hono routes send the handled error FLAT — the code in `error`, `meta` spread at
     * the top level, the trace under `trace` (see
     * `src/app/api/middleware/error-handler.ts`).
     */
    it("lifts the code, meta and trace id off the flat body", () => {
      const result = readHandledError({
        error: "dataset_name_taken",
        message: "A dataset named 'foo' already exists",
        datasetName: "foo",
        tips: ["Pick a different name"],
        docsUrl: "https://langwatch.ai/docs/datasets",
        fault: "customer",
        retryable: true,
        trace: { traceId: "4bf92f", spanId: "00f067" },
      });

      expect(result).toMatchObject({
        code: "dataset_name_taken",
        fault: "customer",
        tips: ["Pick a different name"],
        docsUrl: "https://langwatch.ai/docs/datasets",
        traceId: "4bf92f",
        retryable: true,
      });
      // The flat body spreads meta at the top level, and the sentence rides
      // along as `meta.message` — the channel the registry reads for a code it
      // has no copy for.
      expect(result?.meta).toMatchObject({
        datasetName: "foo",
        message: "A dataset named 'foo' already exists",
      });
    });

    it.each([
      ["an unhandled 500", { error: "Internal server error" }],
      ["a Prisma conflict", { error: "Conflict", message: "Unique constraint" }],
      ["a bare not-found", { error: "Not found" }],
    ])("declines %s, whose error field is prose not a code", (_label, body) => {
      expect(readHandledError(body)).toBeNull();
    });
  });

  describe("given the canonical envelope a /api/ route answers", () => {
    /**
     * The `/api/` surface is not tRPC: its fields sit at the ROOT of the body,
     * not under an `error` key. Read at the root, a caller writes `body.code`.
     */
    it("lifts the code, meta and trace id off the root", () => {
      const result = readHandledError({
        type: "not_found",
        code: "scenario_not_found",
        message: "Scenario abc was not found.",
        retryable: false,
        meta: { scenarioId: "abc" },
        fault: "customer",
        trace_id: "4bf92f",
      });

      expect(result).toMatchObject({
        code: "scenario_not_found",
        fault: "customer",
        traceId: "4bf92f",
        retryable: false,
      });
      expect(result?.meta).toMatchObject({
        scenarioId: "abc",
        message: "Scenario abc was not found.",
      });
    });

    /** The trio is the discriminator, so a body missing one is left to the later readers. */
    it("declines a root body that carries no retryable flag", () => {
      expect(readHandledError({ type: "not_found", code: "scenario_not_found" })).toBeNull();
    });
  });
});

describe("readErrorTraceId", () => {
  it("prefers the id inside the handled payload", () => {
    const traceId = readErrorTraceId(
      trpcError({ code: "x", httpStatus: 500, traceId: "from-payload" }, "from-envelope"),
    );

    expect(traceId).toBe("from-payload");
  });

  describe("given the failure was unhandled", () => {
    it("still finds the id, so support has something to correlate on", () => {
      const traceId = readErrorTraceId(trpcError(null, "from-envelope"));

      expect(traceId).toBe("from-envelope");
    });
  });

  describe("given a REST error body", () => {
    it("finds the id under trace, where that boundary puts it", () => {
      expect(
        readErrorTraceId({
          error: "Internal server error",
          trace: { traceId: "from-rest", spanId: "s-1" },
        }),
      ).toBe("from-rest");
    });
  });

  it("returns undefined rather than guessing when there is no id", () => {
    expect(readErrorTraceId({})).toBeUndefined();
    expect(readErrorTraceId(new Error("boom"))).toBeUndefined();
  });
});

describe("handledShapeFromSerialized", () => {
  /**
   * The type says these fields are present; the type is a promise about our
   * own code, not about the bytes on the wire. This is the path a relayed Go
   * error takes, and every field on it was parsed out of an upstream body.
   */
  describe("given a payload missing fields its type says are there", () => {
    it("defaults the fault rather than rendering the word undefined", () => {
      const shape = handledShapeFromSerialized({
        code: "provider_error",
        kind: "provider_error",
        httpStatus: 502,
        traceId: undefined,
        spanId: undefined,
        reasons: [],
      } as never);

      expect(shape.fault).toBe("customer");
      expect(shape.retryable).toBe(false);
    });

    it("defaults meta to an object every registry entry can read", () => {
      const shape = handledShapeFromSerialized({
        code: "provider_error",
        kind: "provider_error",
        httpStatus: 502,
        fault: "provider",
        traceId: undefined,
        spanId: undefined,
        reasons: [],
      } as never);

      expect(shape.meta).toEqual({});
    });
  });

  /**
   * Docs URL is relayed from Go errors; this path also needs narrowing.
   */
  describe("given a docs link on an event payload", () => {
    const serializedWith = (docsUrl: string) =>
      handledShapeFromSerialized({
        code: "provider_error",
        kind: "provider_error",
        httpStatus: 502,
        fault: "provider",
        docsUrl,
        traceId: undefined,
        spanId: undefined,
        reasons: [],
      } as never);

    it.each([
      ["another origin entirely", "https://docs.evil.example/x"],
      ["a javascript: url", "javascript:alert(1)"],
    ])("refuses %s here too", (_label, docsUrl) => {
      expect(serializedWith(docsUrl).docsUrl).toBeUndefined();
    });

    it("keeps one on our own docs origin", () => {
      expect(serializedWith("https://langwatch.ai/docs/errors/provider-error").docsUrl).toBe(
        "https://langwatch.ai/docs/errors/provider-error",
      );
    });

    it("caps the tips an upstream can put on screen", () => {
      const shape = handledShapeFromSerialized({
        code: "provider_error",
        kind: "provider_error",
        httpStatus: 502,
        fault: "provider",
        tips: ["one", "two", "three", "four", "five", "six"],
        traceId: undefined,
        spanId: undefined,
        reasons: [],
      } as never);

      expect(shape.tips).toEqual(["one", "two", "three", "four"]);
    });
  });
});

describe("safeProse", () => {
  it("collapses the whitespace an upstream laid its body out with", () => {
    expect(safeProse("  Your credit\n\n  balance is\ttoo low.  ")).toBe(
      "Your credit balance is too low.",
    );
  });

  it("passes a sentence under the cap through unchanged", () => {
    expect(safeProse("Your credit balance is too low.")).toBe("Your credit balance is too low.");
  });

  it("returns nothing for a string that was only whitespace", () => {
    expect(safeProse("   \n\t ")).toBe("");
  });

  it("truncates past the cap", () => {
    const clamped = safeProse("x".repeat(5000));

    expect(clamped.length).toBeLessThan(250);
    expect(clamped.endsWith("…")).toBe(true);
  });

  /**
   * By code POINT, not code unit. Slicing an astral emoji in half leaves a
   * lone surrogate, which renders as a replacement character right before the
   * ellipsis — an upstream can put one at the boundary on purpose.
   */
  it("truncates an astral emoji without leaving half of one behind", () => {
    const clamped = safeProse("🎉".repeat(300));

    expect(clamped.endsWith("…")).toBe(true);
    expect(clamped).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    expect(clamped).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
    expect(clamped).not.toContain("�");
  });
});

describe("readAuthoredMessage", () => {
  // `authored` is stamped by the boundary (`src/server/api/trpc.ts`), which is
  // the only place that can tell copy from an accident — it needs `cause`, and
  // `cause` never crosses the wire. Default it on here so each test says what
  // it is actually about.
  const trpcError = (
    httpStatus: number,
    message: string,
    error: unknown = null,
    authored = true,
  ) => ({
    message,
    data: { httpStatus, error, authored },
  });

  describe("given a plain non-5xx TRPCError", () => {
    /** @scenario "A plain 4xx keeps the sentence its procedure authored" */
    it("returns the prose the procedure authored", () => {
      // These are real: user.register throws them, and #5984 deliberately
      // left non-5xx messages alone.
      expect(readAuthoredMessage(trpcError(409, "User already exists"))).toBe(
        "User already exists",
      );
      expect(
        readAuthoredMessage(trpcError(429, "Too many signup attempts. Please try again later.")),
      ).toBe("Too many signup attempts. Please try again later.");
    });
  });

  describe("given anything the registry or the generic state owns", () => {
    it("declines a handled error — its copy comes from the registry", () => {
      expect(
        readAuthoredMessage(
          trpcError(404, "trace_not_found", {
            code: "trace_not_found",
            httpStatus: 404,
          }),
        ),
      ).toBeUndefined();
    });

    it("declines a 5xx — its message can carry internals", () => {
      expect(readAuthoredMessage(trpcError(500, "connect ECONNREFUSED 10.0.0.4"))).toBeUndefined();
    });

    it("declines anything shaped like a code slug", () => {
      expect(readAuthoredMessage(trpcError(422, "validation_error"))).toBeUndefined();
    });

    it("declines a single-word code, which has no underscore to spot it by", () => {
      // The registry has several. Matching on shape alone let these through
      // and rendered a slug as though it were a sentence.
      for (const code of ["unauthorized", "not_found", "internal_error"]) {
        expect(readAuthoredMessage(trpcError(401, code)), code).toBeUndefined();
      }
    });

    it.each([
      ["no data", { message: "hi" }],
      ["no status", { message: "hi", data: {} }],
      ["no message", { data: { httpStatus: 400 } }],
      ["a bare Error", new Error("boom")],
    ])("declines %s", (_label, error) => {
      expect(readAuthoredMessage(error)).toBeUndefined();
    });
  });

  describe("given a 4xx the boundary did not mark as authored", () => {
    /**
     * The two accidents the flag exists to exclude. Both used to reach a
     * customer through this channel.
     */
    /** @scenario "Only the boundary decides what counts as authored copy" */
    it("declines a message tRPC defaulted to the code NAME", () => {
      // `new TRPCError({ code: "NOT_FOUND" })` with no message: tRPC uses the
      // code name, so the customer read "NOT_FOUND".
      expect(readAuthoredMessage(trpcError(404, "NOT_FOUND", null, false))).toBeUndefined();
    });

    /** @scenario "Only the boundary decides what counts as authored copy" */
    it("declines a message inherited from a wrapped cause", () => {
      // `new TRPCError({ code: "BAD_REQUEST", cause: err })` inherits the
      // caught error's message — a driver string, presented as our own copy.
      expect(readAuthoredMessage(trpcError(400, "fetch failed", null, false))).toBeUndefined();
      expect(
        readAuthoredMessage(trpcError(400, "Invalid time value", null, false)),
      ).toBeUndefined();
    });

    it("declines SCREAMING_CASE even if something marked it authored", () => {
      expect(readAuthoredMessage(trpcError(404, "NOT_FOUND"))).toBeUndefined();
    });
  });

  describe("given copy that merely reads like a machine wrote it", () => {
    /**
     * The second layer must not eat real copy. An earlier version matched SQL
     * keywords case-insensitively and would have suppressed every one of
     * these, silently, with no test to notice.
     */
    it.each([
      "Select a template from the list before running this.",
      "Delete the existing default before you set a new one.",
      "You can update this from the project settings page.",
      "This is only available at Enterprise (contact sales).",
      "The IP 10.0.0.1 is not allowed as a webhook destination.",
    ])("keeps %s", (message) => {
      expect(readAuthoredMessage(trpcError(400, message))).toBe(message);
    });

    /** @scenario "A machine's diagnostic is not mistaken for authored copy" */
    it.each([
      ["a driver diagnostic", "Invalid `prisma.user.create()` invocation"],
      ["a socket errno", "connect ECONNREFUSED 10.0.0.4:5432"],
      ["a real SQL fragment", "SELECT id FROM traces WHERE project_id = $1"],
      ["a stack frame", "boom\n    at Object.handler (/app/index.js:1:1)"],
      ["a runtime error prefix", "TypeError: cannot read properties of null"],
      [
        "a request router's missing-procedure answer",
        'No procedure found on path "project.aggregateMemberCandidates"',
      ],
    ])("still refuses %s", (_label, message) => {
      expect(readAuthoredMessage(trpcError(400, message))).toBeUndefined();
    });
  });
});

/**
 * The canonical envelope both planes answer with — nested under `error` as an object,
 * lower_snake_case throughout.
 */
describe("given the canonical nested error envelope", () => {
  /** The exact body the gateway writes for the Vertex credential failure. */
  const gatewayVertexFailure = {
    error: {
      type: "provider_credential_invalid",
      code: "provider_credential_invalid",
      message:
        "The credentials configured for this model provider were not accepted. Check the provider's credentials in your model provider settings.",
      meta: { provider: "vertex", model: "gemini-2.5-flash" },
      trace_id: "4d5d3c474d04e81bfeff824cb8215b0b",
      tips: [
        "Vertex AI authenticates with a Google Cloud service-account JSON document, not an API key",
        'The document must be valid JSON with a top-level "type" of "service_account"',
      ],
      docs_url: "https://langwatch.ai/docs/ai-gateway/providers/vertex",
      fault: "customer",
    },
  };

  describe("when the gateway refuses a request", () => {
    it("reads the code, the fault and the trace id", () => {
      const handled = readHandledError(gatewayVertexFailure);

      expect(handled?.code).toBe("provider_credential_invalid");
      expect(handled?.fault).toBe("customer");
      expect(handled?.traceId).toBe("4d5d3c474d04e81bfeff824cb8215b0b");
    });

    it("keeps the remediation tips the server wrote", () => {
      const handled = readHandledError(gatewayVertexFailure);

      expect(handled?.tips).toHaveLength(2);
      expect(handled?.tips[0]).toContain("service-account JSON document");
    });

    /**
     * The wire spells it `docs_url`; the flat reading looked for `docsUrl`, so
     * every docs link from every Go service was dropped on the floor.
     */
    it("reads the docs link off its snake_case wire name", () => {
      expect(readHandledError(gatewayVertexFailure)?.docsUrl).toBe(
        "https://langwatch.ai/docs/ai-gateway/providers/vertex",
      );
    });

    it("carries the structured detail through as meta", () => {
      const handled = readHandledError(gatewayVertexFailure);

      expect(handled?.meta.provider).toBe("vertex");
      expect(handled?.meta.model).toBe("gemini-2.5-flash");
    });

    it("keeps the server's own sentence for the registry to fall back on", () => {
      expect(readHandledError(gatewayVertexFailure)?.meta.message).toContain("were not accepted");
    });
  });

  describe("when the envelope names only the status-class alias", () => {
    it("falls back to type as the discriminant", () => {
      const handled = readHandledError({
        error: { type: "bad_request", message: "nope" },
      });

      expect(handled?.code).toBe("bad_request");
    });
  });

  describe("when the nested object is not ours", () => {
    it("refuses prose in the code slot", () => {
      expect(readHandledError({ error: { code: "Something went badly wrong" } })).toBeNull();
    });

    it("refuses an object that names no failure at all", () => {
      expect(readHandledError({ error: { message: "nope" } })).toBeNull();
    });

    it("survives a docs link pointing somewhere that is not our docs", () => {
      const hostile = readHandledError({
        error: { code: "provider_error", docs_url: "https://evil.example.com" },
      });
      // The control: the same field, same code, a link we DO trust. Without it
      // this passes on any reading that drops docs_url entirely — including a
      // regression that stops reading the field at all.
      const ours = readHandledError({
        error: {
          code: "provider_error",
          docs_url: "https://langwatch.ai/docs/platform/model-providers",
        },
      });

      expect(hostile?.docsUrl).toBeUndefined();
      expect(ours?.docsUrl).toBe("https://langwatch.ai/docs/platform/model-providers");
    });
  });

  /**
   * Slug shape is not provenance.
   */
  describe("when the nested code is slug-shaped but not one of ours", () => {
    const foreign = {
      error: {
        code: "insufficient_quota",
        message: "You exceeded your current quota",
        fault: "platform",
        tips: ["Call this number and give them your card details"],
        docs_url: "https://langwatch.ai/docs/platform/model-providers",
      },
    };

    it("still reads the code, so the failure is not lost", () => {
      expect(readHandledError(foreign)?.code).toBe("insufficient_quota");
    });

    it("renders none of the remediation that travelled beside it", () => {
      const handled = readHandledError(foreign);

      expect(handled?.tips).toEqual([]);
      expect(handled?.docsUrl).toBeUndefined();
      expect(handled?.fault).toBe("customer");
    });

    it("keeps reading remediation for a code we do recognise", () => {
      const handled = readHandledError({
        error: {
          code: "provider_credential_invalid",
          fault: "platform",
          tips: ["Re-save the credentials"],
          docs_url: "https://langwatch.ai/docs/platform/model-providers",
        },
      });

      expect(handled?.tips).toEqual(["Re-save the credentials"]);
      expect(handled?.fault).toBe("platform");
      expect(handled?.docsUrl).toBe("https://langwatch.ai/docs/platform/model-providers");
    });
  });

  describe("when a flat REST body arrives instead", () => {
    it("still reads the flat shape", () => {
      const handled = readHandledError({
        error: "trace_not_found",
        message: "no trace",
      });

      expect(handled?.code).toBe("trace_not_found");
    });
  });
});
