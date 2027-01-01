import { describe, expect, it } from "vitest";

import { promptTagCountsOf } from "../prompt-variables.ts";

const counts = ({ closed = 0, unclosed = 0, other = 0 }) => ({
  closedConditions: closed,
  unclosedConditions: unclosed,
  otherTags: other,
});

describe("the tags of a judge's prompt", () => {
  /** @scenario "The tags of a prompt are counted by form" */
  it.each([
    ["no tag", "Is {{output}} right? 100% {sure}", counts({})],
    ["a tag that never ends", "{% if input", counts({})],
    ["a condition", "{% if input %}Asked {{input}}{% endif %}", counts({ closed: 1 })],
    ["a condition with an else", "{% if a.b %}x{% else %}y{% endif %}", counts({ closed: 1 })],
    ["tight and wide spacing", "{%if a%}x{%  endif  %}", counts({ closed: 1 })],
    [
      "a raw block inside a condition",
      "{% if a %}{% raw %}{% endif %}{% endraw %}{% endif %}",
      counts({ closed: 1, other: 1 }),
    ],
    ["nested conditions", "{% if a %}{% if b %}x{% endif %}{% endif %}", counts({ closed: 2 })],
  ])("reads %s", (_, prompt, expected) => {
    expect(promptTagCountsOf(prompt)).toEqual(expected);
  });

  /** @scenario "The tags of a prompt are counted by form" */
  it.each([
    ["one that nothing closes", "{% if a %}x", counts({ unclosed: 1 })],
    [
      "the outer of two with one endif",
      "{% if a %}{% if b %}x{% endif %}",
      counts({ closed: 1, unclosed: 1 }),
    ],
    [
      "one left open inside another block",
      "{% for x in y %}{% if a %}",
      counts({ unclosed: 1, other: 1 }),
    ],
  ])("counts an unclosed condition: %s", (_, prompt, expected) => {
    expect(promptTagCountsOf(prompt)).toEqual(expected);
  });

  /** @scenario "The tags of a prompt are counted by form" */
  it.each([
    ["an operator", '{% if a == "x" %}y{% endif %}'],
    ["a filter", "{% if a | size %}y{% endif %}"],
    ["trimmed opener", "{%- if a %}y{% endif %}"],
    ["trimmed closer", "{% if a %}y{%- endif %}"],
    ["an opener over two lines", "{% if\n a %}y{% endif %}"],
    ["a closer over two lines", "{% if a %}y{%\nendif %}"],
    ["an elsif", "{% if a %}x{% elsif b %}y{% endif %}"],
    ["a second else", "{% if a %}x{% else %}y{% else %}z{% endif %}"],
    ["a reserved word", "{% if true %}y{% endif %}"],
    ["a loop around a condition", "{% for x in y %}{% if a %}x{% endif %}{% endfor %}"],
    ["a comment with tags in it", "{% comment %}{% if a %}{%- endcomment -%}"],
    ["an unless", "{% unless a %}x{% endunless %}"],
    ["a tag that is no block", '{% assign a = "x" %}'],
    ["an endif alone", "x{% endif %}"],
  ])("counts another form once: %s", (_, prompt) => {
    expect(promptTagCountsOf(prompt)).toEqual(counts({ other: 1 }));
  });

  /** @scenario "A long prompt of tags that nothing closes is counted quickly" */
  it.each([
    ["raw blocks nothing closes", "{% raw %}", counts({ other: 100_000 })],
    ["tags that never end", "{% if a ", counts({})],
    ["conditions nothing closes", "{% if a %}", counts({ unclosed: 100_000 })],
    [
      "closers of another block",
      "{% if a %}{% endfor %}",
      counts({ unclosed: 100_000, other: 100_000 }),
    ],
  ])("counts 100,000 %s in under two seconds", (_, tag, expected) => {
    const prompt = tag.repeat(100_000);
    const startedAt = performance.now();

    expect(promptTagCountsOf(prompt)).toEqual(expected);
    expect(performance.now() - startedAt).toBeLessThan(2_000);
  });
});
