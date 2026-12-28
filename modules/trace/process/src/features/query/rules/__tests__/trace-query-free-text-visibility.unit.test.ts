import { describe, expect, it } from "vitest";

import { restrictedFieldMatcher } from "../../../../rules/trace-field-attributes.rules.ts";
import {
  traceDerivedAttrPrefixes,
  traceReadMapperPorts,
} from "../../../../rules/trace-read-mapper-ports.rules.ts";
import {
  canSearchCapturedContent,
  hiddenAttributeKeyMatcher,
} from "../../../../rules/trace-read-mappers.rules.ts";
import { traceQueryFields } from "../../../../services/__tests__/fixtures/trace-query-services.fixtures.ts";
import { translateFilterAst, translateTraceTag } from "../trace-query.rules.ts";

const timeRange = { from: 0, to: 1 };
const MEDIA_REF_KEYS = [
  "langwatch.reserved.media_refs.input",
  "langwatch.reserved.media_refs.output",
];

function freeTextSql(searchContent: boolean): string | null {
  return translateFilterAst({
    queryText: "shipped",
    ctx: { paramCounter: 0, nodeCount: 0, params: {}, timeRange },
    translateTag: (tag, negated, ctx) =>
      translateTraceTag({ tag, negated, ctx, fieldDefs: new Map(), searchContent }),
  });
}

describe("free-text search and the viewer's content visibility", () => {
  describe("given a viewer the captured input is hidden from", () => {
    /** @scenario "Free text matches captured content only for a viewer who may read it" */
    it("matches the word against trace and span names only", () => {
      const searchContent = canSearchCapturedContent({
        canSeeCapturedInput: false,
        canSeeCapturedOutput: true,
      });

      const sql = freeTextSql(searchContent);

      expect(searchContent).toBe(false);
      expect(sql).not.toContain("ComputedInput");
      expect(sql).not.toContain("ComputedOutput");
      expect(sql).toContain("TraceName");
      expect(sql).toContain("SpanName");
    });
  });

  describe("given a viewer with a hidden custom attribute", () => {
    it("does not search captured content either", () => {
      expect(
        canSearchCapturedContent({
          canSeeCapturedInput: true,
          canSeeCapturedOutput: true,
          hiddenAttributes: [{ pattern: "secret.*", visibleTo: "Admins" }],
        }),
      ).toBe(false);
    });
  });

  describe("given a viewer under no content protection", () => {
    it("still matches captured input and output", () => {
      const searchContent = canSearchCapturedContent({
        canSeeCapturedInput: true,
        canSeeCapturedOutput: true,
      });

      const sql = freeTextSql(searchContent);

      expect(searchContent).toBe(true);
      expect(sql).toContain("ComputedInput");
      expect(sql).toContain("ComputedOutput");
    });
  });
});

describe("attribute filters and the viewer's content visibility", () => {
  const isHiddenAttribute = hiddenAttributeKeyMatcher({
    protections: { canSeeCapturedInput: false, canSeeCapturedOutput: true },
    contentPrivacy: traceReadMapperPorts.contentPrivacy,
    derivedPrefixes: traceDerivedAttrPrefixes,
  });

  function attributeSql(queryText: string): string | null {
    return translateFilterAst({
      queryText,
      ctx: { paramCounter: 0, nodeCount: 0, params: {}, timeRange },
      translateTag: (tag, negated, ctx) =>
        translateTraceTag({ tag, negated, ctx, fieldDefs: new Map(), isHiddenAttribute }),
    });
  }

  describe("given a viewer the captured input is hidden from", () => {
    /** @scenario "An attribute filter on a value the viewer may not read matches nothing" */
    it("matches nothing on a captured-input attribute", () => {
      expect(attributeSql('span.attribute.gen_ai.prompt:"shipped"')).toBe("0 = 1");
      expect(attributeSql('trace.attribute.langwatch.gen_ai.input.text:"shipped"')).toBe("0 = 1");
    });

    it("still filters on an attribute the viewer may read", () => {
      expect(attributeSql('span.attribute.gen_ai.request.model:"gpt-5"')).toContain(
        "SpanAttributes",
      );
    });
  });
});

describe("attribute filters and a viewer's access to tool calls", () => {
  const visible = { canSee: true, restrictVisibleTo: null };
  const matcherFor = (canSee: boolean, isEventAttribute = false, canSeeInput = true) =>
    hiddenAttributeKeyMatcher({
      isEventAttribute,
      protections: {
        canSeeCapturedInput: canSeeInput,
        canSeeCapturedOutput: true,
        contentCategories: {
          input: visible,
          output: visible,
          system: visible,
          tools: { canSee, restrictVisibleTo: "Admins" },
        },
      },
      contentPrivacy: traceReadMapperPorts.contentPrivacy,
      derivedPrefixes: traceDerivedAttrPrefixes,
    });

  const filterSql = (queryText: string, canSee: boolean, canSeeInput = true): string | null =>
    translateFilterAst({
      queryText,
      ctx: { paramCounter: 0, nodeCount: 0, params: {}, timeRange },
      translateTag: (tag, negated, ctx) =>
        translateTraceTag({
          tag,
          negated,
          ctx,
          fieldDefs: new Map(),
          isHiddenAttribute: matcherFor(canSee, false, canSeeInput),
          isHiddenEventAttribute: matcherFor(canSee, true, canSeeInput),
        }),
    });

  describe("given a viewer who cannot see tool calls", () => {
    /** @scenario "A filter on an unlisted attribute matches nothing" */
    it("hides every key but the ones known to carry no content", () => {
      const isHidden = matcherFor(false);

      const unlisted = ["tool_input", "full_command", "tool.parameters", "app.release_channel"];
      expect(unlisted.map(isHidden)).toEqual([true, true, true, true]);
      expect(["tool_name", "gen_ai.request.model"].map(isHidden)).toEqual([false, false]);
    });

    /** @scenario "A filter on an unlisted attribute matches nothing" */
    it.each([
      ['event.attribute.message:"4471"', "0 = 1"],
      ['span.attribute.pydantic_ai.all_messages:"4471"', "0 = 1"],
      ['span.attribute.error.type:"4471"', "0 = 1"],
    ])("matches nothing on %s", (queryText, sql) => {
      expect(filterSql(queryText, false)).toBe(sql);
    });

    /** @scenario "A filter on an unlisted attribute matches nothing" */
    it("judges a key on an event as the event reads do, which need captured input", () => {
      expect(filterSql('event.attribute.tool_name:"search"', false, false)).toBe("0 = 1");
      expect(filterSql('span.attribute.tool_name:"search"', false, false)).not.toBe("0 = 1");
      expect(filterSql('event.attribute.tool_name:"search"', false)).not.toBe("0 = 1");
    });

    /** @scenario "A filter on an unlisted attribute matches nothing" */
    it("excludes nothing by a negated event key it may not read, under its short alias too", () => {
      expect(filterSql('NOT event.tool_name:"search"', false, false)).toBe("1 = 1");
      expect(filterSql('NOT attribute.tool_name:"search"', false, false)).not.toBe("1 = 1");
    });

    /** @scenario "The addresses of a tool's images are withheld from facets and filters" */
    it("hides the media references", () => {
      expect(MEDIA_REF_KEYS.map(matcherFor(false))).toEqual([true, true]);
    });
  });

  describe("given a viewer who can see tool calls", () => {
    /** @scenario "A filter on an unlisted attribute matches nothing" */
    it("hides none of them", () => {
      expect(["tool_input", "full_command"].map(matcherFor(true))).toEqual([false, false]);
    });

    /** @scenario "A filter on an unlisted attribute matches nothing" */
    it.each(['event.attribute.message:"4471"', 'span.attribute.pydantic_ai.all_messages:"4471"'])(
      "filters on %s",
      (queryText) => {
        expect(filterSql(queryText, true)).not.toBe("0 = 1");
      },
    );

    /** @scenario "The addresses of a tool's images are withheld from facets and filters" */
    it("leaves the media references readable", () => {
      expect(MEDIA_REF_KEYS.map(matcherFor(true))).toEqual([false, false]);
    });
  });
});

describe("field filters and the viewer's attribute rules", () => {
  const fieldSql = (queryText: string, ...patterns: string[]): string | null =>
    translateFilterAst({
      queryText,
      ctx: { paramCounter: 0, nodeCount: 0, params: {}, timeRange },
      translateTag: (tag, negated, ctx) =>
        translateTraceTag({
          tag,
          negated,
          ctx,
          fieldDefs: traceQueryFields.fieldDefByName,
          isHiddenField: restrictedFieldMatcher({
            hiddenAttributes: patterns.map((pattern) => ({ pattern, visibleTo: "Admins" })),
          }),
        }),
    });

  /** @scenario "A filter on a field read from a restricted attribute matches nothing" */
  it("matches nothing by a restricted user, conversation or model, asked for or probed", () => {
    expect(fieldSql("user:user-1", "langwatch.user_id")).toBe("0 = 1");
    expect(fieldSql("has:user", "langwatch.user_id")).toBe("0 = 1");
    expect(fieldSql("conversation:thread-1", "gen_ai.conversation.id")).toBe("0 = 1");
    expect(fieldSql("model:model-1", "metadata.model")).toBe("0 = 1");
  });

  /** @scenario "A filter on a field read from a restricted attribute matches nothing" */
  it("still filters by a field no rule hides", () => {
    expect(fieldSql("user:user-1", "langwatch.customer_id")).toContain("user");
  });
});
