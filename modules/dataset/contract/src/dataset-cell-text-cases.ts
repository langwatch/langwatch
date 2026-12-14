/**
 * Stored values and the text a cell shows for them. The browser's cellText and the server's
 * column filter both run these, so a change to one rule fails the other's test.
 */
export const DATASET_CELL_TEXT_CASES: readonly { value: unknown; text: string }[] = [
  { value: null, text: "" },
  { value: undefined, text: "" },
  { value: "", text: "" },
  { value: "plain", text: "plain" },
  { value: 3, text: "3" },
  { value: 0, text: "0" },
  { value: true, text: "true" },
  { value: false, text: "false" },
  { value: { a: [1] }, text: '{"a":[1]}' },
  { value: [1, "b", null], text: '[1,"b",null]' },
];
