import { LANGWATCH_DECISION_MODEL_ID } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import {
  decisionModelPickerOptions,
  hostedDecisionModelUnavailableNote,
  isHostedDecisionModelOffered,
  rolePickerOptions,
} from "../decision-model-options.ts";

const HOSTED = { value: LANGWATCH_DECISION_MODEL_ID, label: "LangWatch Instant (preview)" };
const OPENAI = { value: "openai/decisions:gpt-6-luna", label: "OpenAI Decisions" };
const LANGWATCH_TITLES = ["LangWatch Instant (preview)", "LangWatch Judge (preview)"];

describe("decisionModelPickerOptions", () => {
  const hostedSubtitle = (isJudgeRouted: boolean) =>
    decisionModelPickerOptions({ pickable: [], isJudgeRouted, isOwnModelEnabled: true }).find(
      (option) => option.value === LANGWATCH_DECISION_MODEL_ID,
    )?.subtitle;

  /** @scenario "LangWatch Instant (preview) reads the same whether or not the judge router flag is on" */
  it("reads Optimized for search and quick classification with the router flag on or off", () => {
    expect(hostedSubtitle(true)).toBe("Optimized for search and quick classification");
    expect(hostedSubtitle(false)).toBe("Optimized for search and quick classification");
  });

  /** @scenario "The column picker lists only the new LangWatch model ids" */
  it("lists only LangWatch Instant (preview) and LangWatch Judge (preview) of LangWatch's ids, never LangWatch Evals (preview)", () => {
    for (const isJudgeRouted of [true, false]) {
      const values = decisionModelPickerOptions({
        pickable: [],
        isJudgeRouted,
        isOwnModelEnabled: true,
      }).map((option) => option.value);
      expect(values).not.toContain("langwatch/evals-preview");
      expect(values.filter((value) => value.startsWith("langwatch/"))).toEqual(
        isJudgeRouted
          ? ["langwatch/instant-preview", "langwatch/judge-preview"]
          : ["langwatch/instant-preview"],
      );
    }
  });

  describe("given own decision models are on", () => {
    const options = decisionModelPickerOptions({
      pickable: [HOSTED, OPENAI],
      isJudgeRouted: false,
      isOwnModelEnabled: true,
    });

    it("lists LangWatch's model first, then every catalogue model", () => {
      expect(options[0]?.value).toBe(LANGWATCH_DECISION_MODEL_ID);
      expect(options.map((option) => option.label)).toEqual(
        expect.arrayContaining(["Inception Mercury Decide", "Decisions API"]),
      );
    });

    it("describes a model that would run and lets it be picked", () => {
      const openai = options.find((option) => option.value === OPENAI.value);
      expect(openai).toMatchObject({ subtitle: "OpenAI's Decisions API, on your OpenAI key." });
      expect(openai?.disabled).toBeFalsy();
    });

    it("lists an own model that would run before the ones that need a key", () => {
      const typesafe = { value: "typesafe/decisions:jev-1.14.0", label: "TypeSafe Jev 1.14" };
      const own = decisionModelPickerOptions({
        pickable: [HOSTED, typesafe],
        isJudgeRouted: false,
        isOwnModelEnabled: true,
      }).filter((option) => option.value !== LANGWATCH_DECISION_MODEL_ID);
      expect(own[0]).toMatchObject({ value: typesafe.value });
      expect(own[0]?.disabled).toBeFalsy();
      expect(own.slice(1).every((option) => option.disabled)).toBe(true);
    });

    it("tells how to enable a model whose provider has no key, and keeps it unpickable", () => {
      const inception = options.find((option) => option.label === "Inception Mercury Decide");
      expect(inception).toMatchObject({
        subtitle: "Add an Inception key in Model Providers to use it.",
        disabled: true,
      });
      const cloudflare = options.find((option) => option.label === "Cloudflare Clef");
      expect(cloudflare?.subtitle).toBe(
        "Add a Cloudflare Workers AI key in Model Providers to use it.",
      );
    });
  });

  it("lists only LangWatch's models while the offer is not loaded", () => {
    const options = decisionModelPickerOptions({
      pickable: undefined,
      isJudgeRouted: true,
      isOwnModelEnabled: true,
    });
    expect(options.map((option) => option.label)).toEqual(LANGWATCH_TITLES);
  });

  it("lists only LangWatch's models, with no add-a-key hint, when own decision models are off", () => {
    const options = decisionModelPickerOptions({
      pickable: [HOSTED],
      isJudgeRouted: true,
      isOwnModelEnabled: false,
    });
    expect(options.map((option) => option.label)).toEqual(LANGWATCH_TITLES);
  });

  it("lists LangWatch Instant (preview) alone, no coming-soon preview, with the router flag off", () => {
    const options = decisionModelPickerOptions({
      pickable: [HOSTED],
      isJudgeRouted: false,
      isOwnModelEnabled: false,
    });
    expect(options.map((option) => option.label)).toEqual(["LangWatch Instant (preview)"]);
  });

  it("lists the previews that are not hosted yet as coming soon, unpickable", () => {
    const options = decisionModelPickerOptions({
      pickable: [HOSTED],
      isJudgeRouted: true,
      isOwnModelEnabled: false,
    });
    expect(options[0]?.disabled).toBeFalsy();
    for (const preview of options.slice(1)) {
      expect(preview).toMatchObject({ disabled: true, hint: "Coming soon" });
    }
  });
});

describe("rolePickerOptions", () => {
  const decisionOptions = decisionModelPickerOptions({
    pickable: [HOSTED, OPENAI],
    isJudgeRouted: true,
    isOwnModelEnabled: true,
  });
  const llmOptions = [{ label: "gpt-6.1-sol", value: "openai/gpt-6.1-sol" }];

  /** @scenario "The Judge picker lists no decision model" */
  it("lists only the LLMs in the Judge picker, no LangWatch or own decision model", () => {
    expect(rolePickerOptions({ role: "JUDGE", decisionOptions, llmOptions })).toEqual(llmOptions);
  });

  it("offers decision models only in the Instant Evals picker", () => {
    expect(rolePickerOptions({ role: "INSTANT_EVALS", decisionOptions, llmOptions })).toEqual(
      decisionOptions,
    );
  });

  it("leaves the other columns to the LLMs", () => {
    expect(rolePickerOptions({ role: "DEFAULT", decisionOptions, llmOptions })).toEqual(llmOptions);
  });
});

describe("isHostedDecisionModelOffered()", () => {
  /** @scenario "LangWatch Instant (preview) is offered where it is released or one switch away" */
  it.each([
    [{ hostedReleased: true, offer: "contact_us" }, true],
    [{ hostedReleased: false, offer: "enable" }, true],
    [{ hostedReleased: false, offer: "ask_admin" }, true],
    [{ hostedReleased: false, offer: "contact_us" }, false],
    [{ hostedReleased: false, offer: "ask_operator" }, false],
    [undefined, true],
  ])("answers %o with %s", (access, offered) => {
    expect(isHostedDecisionModelOffered(access)).toBe(offered);
  });

  /** @scenario "Without LangWatch Instant (preview), the drawer offers only the project's own decision models" */
  it("leaves LangWatch's models out of the picker when not offered", () => {
    const options = decisionModelPickerOptions({
      pickable: [],
      isJudgeRouted: false,
      isOwnModelEnabled: true,
      isHostedOffered: false,
    });

    expect(
      options.find((option) => option.label === "LangWatch Instant (preview)"),
    ).toBeUndefined();
  });
});

describe("hostedDecisionModelUnavailableNote", () => {
  const note = (offer: string, hostedReleased = false) =>
    hostedDecisionModelUnavailableNote({ hostedReleased, offer });

  /** @scenario "Without LangWatch Instant (preview), the drawer says why and how to turn it on" */
  it.each([
    [
      "not_in_license",
      /comes with a LangWatch Enterprise licence that includes it/,
      /check the licence in Settings, License/,
    ],
    [
      "switched_off",
      /switched off for your organization/,
      /switch it back on in Settings, Connect/,
    ],
    ["not_connected", /connected to LangWatch/, /whoever runs the install/i],
    ["ask_operator", /off on this install/, /whoever runs it/],
  ])("says why %s, and what to do about it", (offer, why, how) => {
    const text = note(offer);
    expect(text).toMatch(/^LangWatch Instant \(preview\)/);
    expect(text).toMatch(why);
    expect(text).toMatch(how);
  });

  /** @scenario "Without LangWatch Instant (preview), the drawer says why and how to turn it on" */
  it("says nothing when the model is offered, released, or the answer is not a self-hosted reason", () => {
    expect(note("enable")).toBeNull();
    expect(note("ask_admin")).toBeNull();
    expect(note("contact_us")).toBeNull();
    expect(note("not_connected", true)).toBeNull();
    expect(hostedDecisionModelUnavailableNote(undefined)).toBeNull();
  });

  it("uses no em dash and names no backend model", () => {
    for (const offer of ["not_in_license", "switched_off", "not_connected", "ask_operator"]) {
      expect(note(offer)).not.toMatch(/\u2014|gemini|jev|luna/i);
    }
  });
});
