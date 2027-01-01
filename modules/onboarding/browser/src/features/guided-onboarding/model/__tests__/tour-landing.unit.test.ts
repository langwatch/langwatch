import { describe, expect, it } from "vitest";

import {
  buildKickoff,
  firstNameOf,
  landingNeedsKickoff,
  landingNeedsTour,
  tourStatusForLanding,
} from "../tour-landing.ts";

describe("firstNameOf", () => {
  /** @scenario the kickoff greets the reader by their first name */
  it("takes the first word of a real name", () => {
    expect(firstNameOf("Riley Stone")).toBe("Riley");
  });

  it("trims around a name padded with spaces", () => {
    expect(firstNameOf("  Riley   Stone ")).toBe("Riley");
  });

  it("answers undefined for an email or a missing, empty or blank name", () => {
    expect(firstNameOf("riley@acme.com")).toBeUndefined();
    expect(firstNameOf(undefined)).toBeUndefined();
    expect(firstNameOf(null)).toBeUndefined();
    expect(firstNameOf("")).toBeUndefined();
    expect(firstNameOf("  ")).toBeUndefined();
    expect(firstNameOf("\t\n")).toBeUndefined();
  });
});

describe("landingNeedsTour", () => {
  /** @scenario the coding path queues the kickoff with no tour */
  it("is false for a path with no tour", () => {
    expect(landingNeedsTour({ paths: ["coding"], currentPath: "coding", donePaths: [] })).toBe(
      false,
    );
  });

  it("is true for a fresh path with a tour", () => {
    expect(landingNeedsTour({ paths: ["llmops"], currentPath: "llmops", donePaths: [] })).toBe(
      true,
    );
  });

  /** @scenario a skipped provider still runs the tour */
  it("is true for a fresh path whose provider step was skipped", () => {
    expect(
      landingNeedsTour({
        paths: ["llmops"],
        currentPath: "llmops",
        donePaths: [],
        providerSkippedAt: "2026-10-18T09:00:00.000Z",
      }),
    ).toBe(true);
  });

  /** @scenario a landing after the model prompt was put off does nothing */
  it("is false once the model prompt was put off with no provider since", () => {
    expect(
      landingNeedsTour({
        paths: ["llmops"],
        currentPath: "llmops",
        donePaths: [],
        providerSkippedAt: "2026-10-18T09:00:00.000Z",
        providerPromptDismissedAt: "2026-10-18T09:05:00.000Z",
      }),
    ).toBe(false);
  });

  it("is false once the tour has completed or been skipped", () => {
    expect(
      landingNeedsTour({
        paths: ["gateway"],
        currentPath: "gateway",
        donePaths: [],
        tourSkippedAt: "2026-09-05T10:00:00.000Z",
      }),
    ).toBe(false);
  });
});

describe("landingNeedsKickoff", () => {
  /** @scenario the tour never runs twice for the same path */
  it("is false once a conversation is attached", () => {
    expect(
      landingNeedsKickoff({
        paths: ["llmops"],
        currentPath: "llmops",
        donePaths: [],
        conversationId: "conv_1",
      }),
    ).toBe(false);
  });

  /** @scenario a reload after the tour queues the kickoff again only while no conversation is attached */
  it("is true while no conversation is attached", () => {
    expect(landingNeedsKickoff({ paths: ["llmops"], currentPath: "llmops", donePaths: [] })).toBe(
      true,
    );
  });

  /** @scenario a landing after the model prompt was put off does nothing */
  it("is false once the model prompt was put off, for good", () => {
    const putOff = {
      paths: ["coding" as const],
      currentPath: "coding" as const,
      donePaths: [],
      providerSkippedAt: "2026-10-18T09:00:00.000Z",
      providerPromptDismissedAt: "2026-10-18T09:05:00.000Z",
    };
    expect(landingNeedsKickoff(putOff)).toBe(false);
    expect(landingNeedsKickoff({ ...putOff, provider: "openai" })).toBe(false);
  });
});

describe("tourStatusForLanding", () => {
  /** @scenario the models path goes straight to the kickoff with no tour */
  it("is none for the models path, which has no tour", () => {
    expect(
      tourStatusForLanding({ paths: ["models"], currentPath: "models", donePaths: [] }, "models"),
    ).toBe("none");
    expect(landingNeedsTour({ paths: ["models"], currentPath: "models", donePaths: [] })).toBe(
      false,
    );
  });

  /** @scenario the coding path queues the kickoff with no tour */
  it("is none for a path with no tour", () => {
    expect(
      tourStatusForLanding({ paths: ["coding"], currentPath: "coding", donePaths: [] }, "coding"),
    ).toBe("none");
  });

  it("is skipped when skipped and not completed", () => {
    expect(
      tourStatusForLanding(
        {
          paths: ["gateway"],
          currentPath: "gateway",
          donePaths: [],
          tourSkippedAt: "2026-09-05T10:00:00.000Z",
        },
        "gateway",
      ),
    ).toBe("skipped");
  });

  it("is completed otherwise", () => {
    expect(
      tourStatusForLanding(
        {
          paths: ["llmops"],
          currentPath: "llmops",
          donePaths: [],
          tourCompletedAt: "2026-09-05T10:00:00.000Z",
        },
        "llmops",
      ),
    ).toBe("completed");
  });
});

describe("buildKickoff", () => {
  /** @scenario the kickoff is queued exactly once when the tour ends */
  it("carries the state's fields plus who to greet and how the tour ended", () => {
    const kickoff = buildKickoff({
      path: "llmops",
      state: {
        paths: ["llmops", "gateway"],
        currentPath: "llmops",
        donePaths: [],
        provider: "openai",
        providerModel: "gpt-5",
      },
      orgName: "ACME",
      firstName: "Riley",
      tourStatus: "completed",
    });
    expect(kickoff).toEqual({
      path: "llmops",
      paths: ["llmops", "gateway"],
      provider: "openai",
      providerModel: "gpt-5",
      orgName: "ACME",
      firstName: "Riley",
      tourStatus: "completed",
      gatewayUrl: undefined,
      virtualKeyName: undefined,
      virtualKeyPreview: undefined,
      virtualKeyRevealId: undefined,
      conversationId: null,
    });
  });
});
