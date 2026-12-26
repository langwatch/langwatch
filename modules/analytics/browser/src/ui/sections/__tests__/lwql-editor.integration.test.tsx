/**
 * @vitest-environment jsdom
 * Monaco does not run under jsdom, so it is replaced by a stand-in that hands the editor a
 * recording Monaco. The schema read is mocked so it can fail.
 * @see modules/analytics/specs/analytics-lwql-editor.feature
 */

import type { LangWatchQLSchema } from "@langwatch/analytics-contract";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SCHEMA } from "../../../model/lwql-language/__tests__/lwql-fixture.fixture.ts";

type Suggestion = { label: string; kind: string; detail?: string };
type Suggestions = { suggestions: Suggestion[] };
type Provider = { provideCompletionItems: (model: FakeModel, position: unknown) => Suggestions };
type Marker = { message: string; startLineNumber: number; startColumn: number };

type Recorded = {
  controlledValue: string | undefined;
  provider: Provider | undefined;
  markers: unknown[];
  decorations: unknown[];
  mounted: FakeModel | undefined;
  hasFocus: boolean;
};

const recorded = vi.hoisted((): Recorded => ({
  controlledValue: undefined,
  provider: undefined,
  markers: [],
  decorations: [],
  mounted: undefined,
  hasFocus: true,
}));

class FakeModel {
  readonly uri = { toString: () => "inmemory://lwql/test.lwql" };
  constructor(private text: string) {}
  getValue = () => this.text;
  setValue = (text: string) => {
    this.text = text;
  };
  getOffsetAt = () => this.text.length;
  getPositionAt = (offset: number) => ({ lineNumber: 1, column: offset + 1 });
  getWordAtPosition = () => null;
}

function fakeMonaco() {
  const kinds = new Proxy({}, { get: (_target, key) => String(key) });
  return {
    MarkerSeverity: { Error: 8, Warning: 4, Info: 2 },
    languages: {
      CompletionItemKind: kinds,
      CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
      CompletionItemTag: { Deprecated: 1 },
      register: vi.fn(),
      setLanguageConfiguration: vi.fn(),
      setMonarchTokensProvider: vi.fn(),
      registerHoverProvider: vi.fn(),
      registerCompletionItemProvider: (_id: string, provider: Provider) => {
        recorded.provider = provider;
      },
    },
    editor: {
      setModelMarkers: (_model: unknown, _owner: string, markers: unknown[]) => {
        recorded.markers = markers;
      },
    },
  };
}

vi.mock("@monaco-editor/react", () => ({
  default: (props: {
    value?: string;
    defaultValue: string;
    beforeMount: (monaco: unknown) => void;
    onMount: (editor: unknown, monaco: unknown) => void;
    options: { readOnly?: boolean };
  }) => {
    const mountedOnce = useRef(false);
    const attach = (element: HTMLTextAreaElement | null) => {
      if (!element || mountedOnce.current) return;
      mountedOnce.current = true;
      const monaco = fakeMonaco();
      recorded.controlledValue = props.value;
      const model = new FakeModel(props.defaultValue);
      props.beforeMount(monaco);
      recorded.mounted = model;
      props.onMount(
        {
          getModel: () => model,
          createDecorationsCollection: (decorations: unknown[]) => {
            recorded.decorations = decorations;
            return {
              set: (next: unknown[]) => {
                recorded.decorations = next;
              },
            };
          },
          hasTextFocus: () => recorded.hasFocus,
          getValue: model.getValue,
          setValue: model.setValue,
          getDomNode: () => element.parentElement,
        },
        monaco,
      );
    };
    return (
      <textarea
        ref={attach}
        data-testid="lwql-input"
        defaultValue={props.defaultValue}
        readOnly={props.options.readOnly}
      />
    );
  },
}));

import { LwqlEditor } from "../lwql-editor.tsx";

function mount({
  schema,
  value = "SEL",
  markers,
  litLines,
}: {
  schema?: LangWatchQLSchema;
  value?: string;
  markers?: Marker[];
  litLines?: readonly number[];
}) {
  return renderWithDesignSystem(
    <LwqlEditor
      schema={schema}
      value={value}
      onChange={vi.fn()}
      markers={markers?.map((m) => ({
        message: m.message,
        line: m.startLineNumber,
        column: m.startColumn,
      }))}
      litLines={litLines}
    />,
  );
}

function completions(): Suggestion[] {
  const { provider, mounted } = recorded;
  if (!provider || !mounted) throw new Error("the editor has not mounted yet");
  return provider.provideCompletionItems(mounted, {}).suggestions;
}

function completionLabels(): string[] {
  return completions().map((s) => s.label);
}

describe("LwqlEditor", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    recorded.hasFocus = true;
  });

  describe("given an editor given a schema", () => {
    describe("when the editor loads", () => {
      /** @scenario "The editor completes against the schema its host gives it" */
      it("offers completion against that schema", async () => {
        mount({ schema: SCHEMA, value: "SELECT 1 FROM " });
        await screen.findByTestId("lwql-input");
        await waitFor(() => expect(completionLabels()).toEqual(["traces", "spans"]));
      });
    });
  });

  describe("given an editor the member is typing in", () => {
    describe("when the host re-renders with the text it last saw", () => {
      /** @scenario "Typing ahead of the host keeps the text, the cursor and the completion list" */
      it("seeds the editor once and never hands it a controlled value to replay", async () => {
        mount({ schema: SCHEMA, value: "SELECT * FROM tr" });
        await screen.findByTestId("lwql-input");
        expect(recorded.mounted?.getValue()).toBe("SELECT * FROM tr");
        expect(recorded.controlledValue).toBeUndefined();
      });
    });
  });

  describe("given an editor given a schema and a statement reading a dataset", () => {
    describe("when the member asks for completion in the WHERE clause", () => {
      /** @scenario "The editor offers typed columns and functions alongside keywords" */
      it("offers the dataset's columns with their type, the functions and the keywords", async () => {
        mount({ schema: SCHEMA, value: "SELECT * FROM analytics.traces WHERE Dur" });
        await screen.findByTestId("lwql-input");
        await waitFor(() =>
          expect(completions()).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                label: "DurationMs",
                kind: "Field",
                detail: "UInt64 (ms)",
              }),
              expect.objectContaining({ label: "count", kind: "Function" }),
              expect.objectContaining({ label: "WHERE", kind: "Keyword" }),
            ]),
          ),
        );
      });
    });
  });

  describe("given an editor given no schema because it is loading or the read failed", () => {
    describe("when the editor is mounted and the member asks for completion", () => {
      /** @scenario "A missing schema leaves a working editor that still completes keywords" */
      it("stays editable and offers keywords", async () => {
        mount({ value: "SEL" });
        const input = await screen.findByTestId("lwql-input");
        expect(input.hasAttribute("readonly")).toBe(false);
        await waitFor(() => {
          expect(completionLabels()).toContain("SELECT");
          expect(completionLabels()).not.toContain("count");
        });
      });
    });
  });

  describe("given an editor given lines its host just changed", () => {
    describe("when the editor is mounted", () => {
      /** @scenario "Lines the host just changed are tinted whole" */
      it("tints each of them, and none the statement does not have", async () => {
        mount({ schema: SCHEMA, value: "SELECT 1\nFROM traces", litLines: [2, 3] });
        await screen.findByTestId("lwql-input");
        await waitFor(() =>
          expect(recorded.decorations).toEqual([
            {
              range: { startLineNumber: 2, startColumn: 1, endLineNumber: 2, endColumn: 1 },
              options: { isWholeLine: true, className: "lw-sql-line-lit" },
            },
          ]),
        );
      });
    });
  });

  describe("given an editor the member is not typing in", () => {
    describe("when the host changes the text and the lines it just changed at once", () => {
      /** @scenario "Lines of a statement the host just wrote are tinted on that statement" */
      it("tints the lines of the new text", async () => {
        recorded.hasFocus = false;
        const { rerender } = mount({ schema: SCHEMA, value: "SELECT 1" });
        await screen.findByTestId("lwql-input");
        await waitFor(() => expect(recorded.mounted?.getValue()).toBe("SELECT 1"));

        rerender(
          <LwqlEditor
            schema={SCHEMA}
            value={"SELECT 1\nFROM traces"}
            onChange={vi.fn()}
            litLines={[2]}
          />,
        );

        await waitFor(() => expect(recorded.mounted?.getValue()).toBe("SELECT 1\nFROM traces"));
        expect(recorded.decorations).toEqual([
          expect.objectContaining({ range: expect.objectContaining({ startLineNumber: 2 }) }),
        ]);
      });
    });
  });

  describe("given an editor given a marker at a line and column", () => {
    describe("when the editor is mounted", () => {
      /** @scenario "Markers the host passes are drawn at their position" */
      it("carries the marker with its message and position", async () => {
        mount({
          schema: SCHEMA,
          markers: [{ message: "Not allowed", startLineNumber: 1, startColumn: 8 }],
        });
        await screen.findByTestId("lwql-input");
        await waitFor(() =>
          expect(recorded.markers).toEqual([
            expect.objectContaining({ message: "Not allowed", startLineNumber: 1, startColumn: 8 }),
          ]),
        );
      });
    });
  });
});
