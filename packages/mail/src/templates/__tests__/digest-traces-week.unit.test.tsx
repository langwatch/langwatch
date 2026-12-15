import { describe, expect, it } from "vitest";

import {
  type DigestTracesWeekProps,
  digestTracesWeekProps,
  digestTracesWeekSubject,
  digestTracesWeekTemplate,
  tracesCaption,
} from "../digest-traces-week.tsx";
import { renderMailTemplate } from "../registry.ts";

const fixture = (name: string): DigestTracesWeekProps => {
  const found = digestTracesWeekTemplate.fixtures.find((each) => each.name === name);
  if (!found) throw new Error(`fixture missing: ${name}`);
  return digestTracesWeekProps.parse(found.props);
};

const everyFixture = digestTracesWeekTemplate.fixtures.map((each) =>
  digestTracesWeekProps.parse(each.props),
);

describe("the simple stats weekly digest (ADR-004 version A)", () => {
  describe("given a busy project's week", () => {
    /** @scenario "The simple stats email shows one project's week and never asks to sample" */
    it("shows its traces, errors, cost, tokens, latency, top models and eval pass rates", async () => {
      const { text } = await renderMailTemplate(digestTracesWeekTemplate, fixture("busy project"));

      for (const shown of [
        "128,430",
        "traces, up 18% on last week",
        "1,284",
        "errors, 1.0% of traces",
        "$642.18",
        "96.5M",
        "820 ms",
        "Latency p95",
        "gpt-5",
        "claude-sonnet-4",
        "Faithfulness",
        "94%",
        "Custom evaluations",
        "Open the traces",
      ]) {
        expect(text).toContain(shown);
      }
    });
  });

  describe("given a week with no evaluator pass or fail", () => {
    /** @scenario "The simple stats email says when no evaluator recorded a pass or fail" */
    it("shows one muted line and no Evaluations table", async () => {
      const { text } = await renderMailTemplate(
        digestTracesWeekTemplate,
        fixture("small project, no evaluations"),
      );

      expect(text).toContain("No evaluator recorded a pass or fail this week.");
      expect(text).not.toContain("Pass rate");
    });
  });

  describe("given every fixture", () => {
    /** @scenario "The simple stats email shows one project's week and never asks to sample" */
    it("never asks the reader to sample or to choose which traces to keep", async () => {
      for (const props of everyFixture) {
        const { subject, html, text } = await renderMailTemplate(digestTracesWeekTemplate, props);

        for (const words of [subject, html, text]) {
          expect(words).not.toMatch(/sampl|traces to keep|which traces/i);
        }
      }
    });

    /** @scenario "The simple stats email shows one project's week and never asks to sample" */
    it("says why it arrived without naming a role, and offers to turn the digest off", async () => {
      const reasons = await Promise.all(
        everyFixture.map(async (props) => {
          const { text } = await renderMailTemplate(digestTracesWeekTemplate, props);
          expect(text).toContain("turn off the weekly digest.");
          return props.organizationName;
        }),
      );
      const { text: named } = await renderMailTemplate(
        digestTracesWeekTemplate,
        fixture("busy project"),
      );
      const { text: unnamed } = await renderMailTemplate(
        digestTracesWeekTemplate,
        fixture("quiet week after a spike"),
      );

      expect(reasons).toContain(null);
      expect(named).toContain("You get this because you're in Harbourline.");
      expect(unnamed).toContain("You get this because you have a LangWatch account.");
      expect(named).not.toMatch(/member of|admin/i);
    });

    /** @scenario "The plan row and the subject never name the organization twice" */
    it("has a subject with no colon, so the send's organization prefix is its only one", () => {
      for (const props of everyFixture) {
        expect(digestTracesWeekSubject(props)).not.toContain(":");
      }
    });
  });
});

describe("the headline stats", () => {
  it("keeps a gap after each column, so a long caption never runs into the next", async () => {
    const { html } = await renderMailTemplate(digestTracesWeekTemplate, fixture("busy project"));
    const cells = html.match(/<td style="width:33%;vertical-align:top[^"]*"/g) ?? [];

    expect(cells).toHaveLength(3);
    for (const cell of cells) {
      expect(cell).toContain("padding-right:16px");
      expect(cell).toContain("overflow-wrap:break-word");
    }
  });
});

describe("tracesCaption()", () => {
  it("says how the week compares with last week, when last week was read", () => {
    expect(tracesCaption({ traces: 120 })).toBe("traces this week");
    expect(tracesCaption({ traces: 120, previousTraces: 120 })).toBe(
      "traces, the same as last week",
    );
    expect(tracesCaption({ traces: 120, previousTraces: 0 })).toBe(
      "traces, up from none last week",
    );
    expect(tracesCaption({ traces: 60, previousTraces: 120 })).toBe(
      "traces, down 50% on last week",
    );
  });
});
