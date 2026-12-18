/**
 * The thumbs and the marker on their own: what a press saves, what the box shows, how the keyboard
 * leaves it. Spec: modules/experiment/specs/experiment-result-feedback.feature
 * @vitest-environment jsdom
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { ResultFeedbackProvider } from "../../../../behavior/result-feedback-context.ts";
import { EMPTY_FEEDBACK_INDEX, type FeedbackEntry } from "../../../../model/result-feedback.ts";
import { FeedbackMarker } from "../feedback-marker.tsx";
import { FeedbackReadError } from "../feedback-read-error.tsx";
import { FeedbackThumbs } from "../feedback-thumbs.tsx";

/** jsdom has no IntersectionObserver, which the popover's positioning asks for. */
const stubIntersectionObserver = () =>
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    },
  );

beforeEach(stubIntersectionObserver);

const entry = (overrides: Partial<FeedbackEntry>): FeedbackEntry => ({
  id: "fb-1",
  rowIndex: 0,
  targetId: "target-a",
  traceId: "trace-1",
  runId: "run-1",
  verdict: "up",
  comment: null,
  category: null,
  author: { id: "user-me", name: "Me" },
  createdAt: Date.now(),
  updatedAt: Date.now(),
  isStoredInRun: true,
  isOwn: true,
  ...overrides,
});

const renderThumbs = (entries: FeedbackEntry[] = []) => {
  const onRate = vi.fn();
  const onRemove = vi.fn();
  const onOpenChange = vi.fn();
  renderWithDesignSystem(
    <FeedbackThumbs
      targetId="target-a"
      entries={entries}
      onRate={onRate}
      onRemove={onRemove}
      onOpenChange={onOpenChange}
    />,
  );
  return { onRate, onRemove, onOpenChange };
};

// The popover closes through an exit animation, which a loaded CI runner can stretch past 1s.
const CLOSE_TIMEOUT_MS = 5_000;

describe("FeedbackThumbs", () => {
  afterEach(cleanup);

  /** @scenario A thumb saves at once and opens the comment box */
  it("saves a pressed thumb at once and opens the comment box", async () => {
    const user = userEvent.setup();
    const { onRate, onOpenChange } = renderThumbs();

    await user.click(screen.getByRole("button", { name: /thumbs down/i }));

    expect(onRate).toHaveBeenCalledWith({ verdict: "down", comment: undefined });
    expect(await screen.findByRole("textbox", { name: /comment/i })).toBeVisible();
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
  });

  /** @scenario A quick change of mind saves the last thumb pressed */
  it("sends the last thumb pressed while the first write is still open", () => {
    const onRate = vi.fn().mockReturnValue(new Promise(() => {}));
    const thumbs = (entries: FeedbackEntry[]) => (
      <FeedbackThumbs targetId="target-a" entries={entries} onRate={onRate} onRemove={vi.fn()} />
    );
    const { rerender } = renderWithDesignSystem(thumbs([]));
    const press = (name: RegExp) => fireEvent.click(screen.getByRole("button", { name }));

    press(/thumbs up/i);
    // The list on screen shows the first press while the second is still queued.
    rerender(thumbs([entry({ verdict: "up" })]));
    press(/thumbs down/i);
    press(/thumbs up/i);

    expect(onRate.mock.calls.map(([call]) => call.verdict)).toEqual(["up", "down", "up"]);
  });

  /** @scenario A quick change of mind saves the last thumb pressed */
  it("does not resend the last thumb when an earlier write settles first", async () => {
    const settle: (() => void)[] = [];
    const onRate = vi
      .fn()
      .mockImplementation(() => new Promise<void>((resolve) => settle.push(resolve)));
    const thumbs = (entries: FeedbackEntry[]) => (
      <FeedbackThumbs targetId="target-a" entries={entries} onRate={onRate} onRemove={vi.fn()} />
    );
    const { rerender } = renderWithDesignSystem(thumbs([]));
    const press = (name: RegExp) => fireEvent.click(screen.getByRole("button", { name }));

    press(/thumbs up/i);
    rerender(thumbs([entry({ verdict: "down" })]));
    press(/thumbs down/i);
    press(/thumbs up/i);
    settle[0]?.();
    await Promise.resolve();
    await Promise.resolve();
    press(/thumbs up/i);

    expect(onRate.mock.calls.map(([call]) => call.verdict)).toEqual(["up", "down", "up"]);
  });

  /** @scenario A comment typed after a quick change of mind keeps the last thumb */
  it.each(["Save", "Escape"])("sends the comment with the last thumb on %s", async (how) => {
    const user = userEvent.setup();
    const onRate = vi.fn().mockReturnValue(new Promise(() => {}));
    const thumbs = (entries: FeedbackEntry[]) => (
      <FeedbackThumbs targetId="target-a" entries={entries} onRate={onRate} onRemove={vi.fn()} />
    );
    const { rerender } = renderWithDesignSystem(thumbs([]));
    fireEvent.click(screen.getByRole("button", { name: /thumbs up/i }));
    rerender(thumbs([entry({ verdict: "up" })]));
    fireEvent.click(screen.getByRole("button", { name: /thumbs down/i }));

    await user.type(await screen.findByRole("textbox", { name: /comment/i }), "bad");
    if (how === "Save") await user.click(screen.getByRole("button", { name: "Save" }));
    else await user.keyboard("{Escape}");

    expect(onRate).toHaveBeenLastCalledWith({ verdict: "down", comment: "bad" });
  });

  /** @scenario A thumb pressed over a typed comment saves both */
  it.each(["up", "down"] as const)("sends the typed comment with thumbs %s", async (verdict) => {
    const user = userEvent.setup();
    const { onRate } = renderThumbs([entry({ verdict: "up" })]);
    fireEvent.click(screen.getByRole("button", { name: /thumbs up/i }));
    await user.type(await screen.findByRole("textbox", { name: /comment/i }), "bad");

    // A bare click: no pointer-down, so the popover has not been dismissed yet.
    fireEvent.click(screen.getByTestId(`feedback-${verdict}-target-a`));

    expect(onRate.mock.calls).toEqual([[{ verdict, comment: "bad" }]]);
  });

  /** @scenario The same thumb is sent again once its verdict is gone */
  it("sends the thumb again when the cell shows no verdict while a write is open", () => {
    const onRate = vi.fn().mockReturnValue(new Promise(() => {}));
    const thumbs = (entries: FeedbackEntry[]) => (
      <FeedbackThumbs targetId="target-a" entries={entries} onRate={onRate} onRemove={vi.fn()} />
    );
    const { rerender } = renderWithDesignSystem(thumbs([]));
    fireEvent.click(screen.getByRole("button", { name: /thumbs down/i }));
    rerender(thumbs([entry({ verdict: "down" })]));
    rerender(thumbs([]));
    fireEvent.click(screen.getByRole("button", { name: /thumbs down/i }));

    expect(onRate).toHaveBeenCalledTimes(2);
  });

  /** @scenario The same thumb is sent again once its verdict is gone */
  it("sends the thumb again straight after Remove", async () => {
    const user = userEvent.setup();
    const onRate = vi.fn().mockReturnValue(new Promise(() => {}));
    renderWithDesignSystem(
      <FeedbackThumbs
        targetId="target-a"
        entries={[entry({ verdict: "up" })]}
        onRate={onRate}
        onRemove={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /thumbs down/i }));
    await user.click(await screen.findByRole("button", { name: /remove/i }));
    fireEvent.click(screen.getByRole("button", { name: /thumbs down/i }));

    expect(onRate.mock.calls.map(([call]) => call.verdict)).toEqual(["down", "down"]);
  });

  it("names the action and marks the person's own thumb as pressed", () => {
    renderThumbs([entry({ verdict: "up" })]);

    expect(screen.getByRole("button", { name: /thumbs up/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: /thumbs down/i })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  /** @scenario Pressing the active thumb opens the comment box and keeps the verdict */
  it("opens the comment box on the active thumb without saving or deleting", async () => {
    const user = userEvent.setup();
    const { onRate, onRemove } = renderThumbs([entry({ verdict: "up", comment: "Good" })]);

    await user.click(screen.getByRole("button", { name: /thumbs up/i }));

    expect(await screen.findByRole("textbox", { name: /comment/i })).toHaveValue("Good");
    expect(onRate).not.toHaveBeenCalled();
    expect(onRemove).not.toHaveBeenCalled();
  });

  it("sends no comment when the person switches thumb, so the saved one stays", async () => {
    const user = userEvent.setup();
    const { onRate } = renderThumbs([entry({ verdict: "up", comment: "Good" })]);

    await user.click(screen.getByRole("button", { name: /thumbs down/i }));

    expect(onRate).toHaveBeenCalledWith({ verdict: "down", comment: undefined });
  });

  it("saves the typed comment and closes the box, returning focus to the thumb", async () => {
    const user = userEvent.setup();
    const { onRate } = renderThumbs([entry({ verdict: "up" })]);
    await user.click(screen.getByRole("button", { name: /thumbs up/i }));
    const box = await screen.findByRole("textbox", { name: /comment/i });

    await user.type(box, "Too long");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(onRate).toHaveBeenCalledWith({ verdict: "up", comment: "Too long" });
    await waitFor(() => expect(screen.queryByRole("textbox")).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: /thumbs up/i })).toHaveFocus();
  });

  /** @scenario A saved comment that lists late is shown and kept by Save */
  it("shows a saved comment that arrives after the box opened and does not wipe it on Save", async () => {
    const user = userEvent.setup();
    const onRate = vi.fn();
    const ui = (entries: FeedbackEntry[]) => (
      <FeedbackThumbs targetId="target-a" entries={entries} onRate={onRate} onRemove={vi.fn()} />
    );
    const { rerender } = renderWithDesignSystem(ui([]));
    await user.click(screen.getByRole("button", { name: /thumbs up/i }));
    await screen.findByRole("textbox", { name: /comment/i });

    rerender(ui([entry({ comment: "saved earlier" })]));

    expect(screen.getByRole("textbox", { name: /comment/i })).toHaveValue("saved earlier");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onRate).toHaveBeenLastCalledWith({ verdict: "up", comment: undefined });
  });

  /** @scenario Removing a verdict is a button in the comment box */
  it("removes the person's own verdict only from the box", async () => {
    const user = userEvent.setup();
    const own = entry({ verdict: "up" });
    const { onRemove } = renderThumbs([own]);
    await user.click(screen.getByRole("button", { name: /thumbs up/i }));

    await user.click(await screen.findByRole("button", { name: "Remove" }));

    expect(onRemove).toHaveBeenCalledWith(own);
  });

  /** @scenario Escape closes the comment box and leaves the expanded cell open */
  it("closes the box on Escape and tells the cell it is no longer open", async () => {
    const user = userEvent.setup();
    const { onOpenChange } = renderThumbs([entry({ verdict: "up" })]);
    await user.click(screen.getByRole("button", { name: /thumbs up/i }));
    await screen.findByRole("textbox", { name: /comment/i });

    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("textbox")).not.toBeInTheDocument());
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });
});

/** Entries and presence the test changes from outside, like the cell's list does. */
function ChangingThumbs({
  onRate,
  onOpenChange,
}: {
  onRate: () => void | Promise<boolean>;
  onOpenChange?: (isOpen: boolean) => void;
}) {
  const [entries, setEntries] = useState<FeedbackEntry[]>([]);
  const [isShown, setIsShown] = useState(true);
  return (
    <>
      <button onClick={() => setEntries([entry({ id: "fb-server", comment: null })])}>
        server answers
      </button>
      <button onClick={() => setEntries([entry({ id: "pending:target-a:0" })])}>pending</button>
      <button onClick={() => setIsShown(false)}>remove control</button>
      {isShown && (
        <FeedbackThumbs
          targetId="target-a"
          entries={entries}
          onRate={onRate}
          onRemove={vi.fn()}
          onOpenChange={onOpenChange}
        />
      )}
    </>
  );
}

describe("FeedbackThumbs while a save is in flight", () => {
  afterEach(cleanup);

  /** @scenario A comment being typed survives the server answering the first save */
  it("keeps the typed comment and the focus when the pending verdict gets its server id", async () => {
    const user = userEvent.setup();
    renderWithDesignSystem(<ChangingThumbs onRate={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: /thumbs up/i }));
    const box = await screen.findByRole("textbox", { name: /comment/i });
    fireEvent.click(screen.getByRole("button", { name: "pending" }));
    await user.type(box, "Too long");

    fireEvent.click(screen.getByRole("button", { name: "server answers" }));

    const after = screen.getByRole("textbox", { name: /comment/i });
    expect(after).toBe(box);
    expect(after).toHaveValue("Too long");
  });

  it("does not offer Remove for a verdict the server has not answered for", async () => {
    const user = userEvent.setup();
    renderWithDesignSystem(<ChangingThumbs onRate={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "pending" }));
    await user.click(screen.getByRole("button", { name: /thumbs up/i }));

    expect(await screen.findByRole("button", { name: "Remove" })).toBeDisabled();
  });

  /** @scenario A refused comment save keeps the box open with the typed text */
  it("stays open with the text when the save is refused and closes once it is kept", async () => {
    const user = userEvent.setup();
    const onRate = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    renderWithDesignSystem(
      <FeedbackThumbs
        targetId="target-a"
        entries={[entry({ verdict: "up" })]}
        onRate={onRate}
        onRemove={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("button", { name: /thumbs up/i }));
    await user.type(await screen.findByRole("textbox", { name: /comment/i }), "Needs work");

    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("textbox", { name: /comment/i })).toHaveValue("Needs work");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("textbox")).not.toBeInTheDocument());
  });

  /** @scenario Text typed while a save is pending is not lost */
  it("does not take text typed while the save is pending", async () => {
    const user = userEvent.setup();
    const onRate = vi.fn().mockReturnValue(new Promise(() => {}));
    renderWithDesignSystem(
      <FeedbackThumbs
        targetId="target-a"
        entries={[entry({ verdict: "up" })]}
        onRate={onRate}
        onRemove={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("button", { name: /thumbs up/i }));
    const box = await screen.findByRole("textbox", { name: /comment/i });
    await user.type(box, "first");
    await user.click(screen.getByRole("button", { name: "Save" }));

    await user.type(box, " second");

    expect(box).toHaveValue("first");
  });

  /** @scenario The comment box is a named dialog */
  it("names the comment box for a screen reader", async () => {
    const user = userEvent.setup();
    renderThumbs([entry({ verdict: "up" })]);

    await user.click(screen.getByRole("button", { name: /thumbs up/i }));

    expect(await screen.findByRole("dialog", { name: /feedback on this output/i })).toBeVisible();
  });

  /** @scenario A control that goes away with its box open frees the cell's Escape */
  it("tells the cell the box is closed when the thumbs unmount while it is open", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    renderWithDesignSystem(<ChangingThumbs onRate={vi.fn()} onOpenChange={onOpenChange} />);
    await user.click(screen.getByRole("button", { name: /thumbs up/i }));
    await screen.findByRole("textbox", { name: /comment/i });

    fireEvent.click(screen.getByRole("button", { name: "remove control" }));

    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });
});

describe("FeedbackMarker", () => {
  afterEach(cleanup);

  const renderMarker = ({ entries, mayRate }: { entries: FeedbackEntry[]; mayRate: boolean }) =>
    renderWithDesignSystem(
      <FeedbackMarker
        targetId="target-a"
        entries={entries}
        mayRate={mayRate}
        onRate={vi.fn()}
        onRemove={vi.fn()}
      />,
    );

  it("renders nothing while the cell has no feedback", () => {
    renderMarker({ entries: [], mayRate: true });

    expect(screen.queryByTestId("feedback-marker-target-a")).not.toBeInTheDocument();
  });

  /** @scenario A reader without the annotation permission reads the verdicts but cannot rate */
  it("opens a read-only list of colleagues' verdicts for a reader who may not rate", async () => {
    const user = userEvent.setup();
    renderMarker({
      entries: [
        entry({ id: "a", isOwn: false, comment: "Too curt", author: { id: "u2", name: "Ana" } }),
        entry({ id: "b", isOwn: false, verdict: "down", author: null }),
      ],
      mayRate: false,
    });

    await user.click(screen.getByRole("button", { name: "Feedback: 1 up, 1 down, with comments" }));

    expect(await screen.findByText("Ana")).toBeVisible();
    expect(screen.getByText("Too curt")).toBeVisible();
    expect(screen.getByText("Deleted user")).toBeVisible();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
  });

  /** @scenario A reader without the annotation permission reads the verdicts but cannot rate */
  it("also lists the reader's own verdict when a colleague has rated too", async () => {
    const user = userEvent.setup();
    renderMarker({
      entries: [
        entry({ id: "a", comment: "Mine, before my seat changed" }),
        entry({ id: "b", isOwn: false, comment: "Theirs", author: { id: "u2", name: "Ana" } }),
      ],
      mayRate: false,
    });

    await user.click(screen.getByRole("button", { name: /Feedback: 2 up/ }));

    expect(await screen.findByText("Mine, before my seat changed")).toBeVisible();
    expect(screen.getByText("Theirs")).toBeVisible();
  });

  /** @scenario A marker forgets the comment it saved */
  it("does not send a saved draft again when the marker is reopened and dismissed", async () => {
    const user = userEvent.setup();
    const onRate = vi.fn();
    const own = entry({ id: "mine", isOwn: true, comment: null });
    const view = renderWithDesignSystem(
      <FeedbackMarker
        targetId="target-a"
        entries={[own]}
        mayRate
        onRate={onRate}
        onRemove={vi.fn()}
      />,
    );
    await user.click(screen.getByTestId("feedback-marker-target-a"));
    await user.type(await screen.findByRole("textbox", { name: /comment/i }), "first");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onRate).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("textbox")).not.toBeInTheDocument(), {
      timeout: CLOSE_TIMEOUT_MS,
    });

    view.rerender(
      <FeedbackMarker
        targetId="target-a"
        entries={[{ ...own, comment: "second" }]}
        mayRate
        onRate={onRate}
        onRemove={vi.fn()}
      />,
    );
    await user.click(screen.getByTestId("feedback-marker-target-a"));
    await screen.findByRole("textbox", { name: /comment/i });
    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("textbox")).not.toBeInTheDocument(), {
      timeout: CLOSE_TIMEOUT_MS,
    });
    expect(onRate).toHaveBeenCalledTimes(1);
  });
});

describe("FeedbackMarker whose entries go away while open", () => {
  afterEach(cleanup);

  /** @scenario A control that goes away with its box open frees the cell's Escape */
  it("tells the cell the box is closed when its last entry is removed", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const Host = () => {
      const [entries, setEntries] = useState([entry({ isOwn: false })]);
      return (
        <>
          <button onClick={() => setEntries([])}>empty</button>
          <FeedbackMarker
            targetId="target-a"
            entries={entries}
            mayRate={false}
            onRate={vi.fn()}
            onRemove={vi.fn()}
            onOpenChange={onOpenChange}
          />
        </>
      );
    };
    renderWithDesignSystem(<Host />);
    await user.click(screen.getByTestId("feedback-marker-target-a"));
    await screen.findByTestId("feedback-panel");

    fireEvent.click(screen.getByRole("button", { name: "empty" }));

    await waitFor(() => expect(onOpenChange).toHaveBeenLastCalledWith(false));
  });
});

/** A marker beside the thumbs whose save clears the category, then waits to be refused. */
function RefusedClear({ own, gate }: { own: FeedbackEntry; gate: { refuse: () => void } }) {
  const [entries, setEntries] = useState([own]);
  const onRate = async () => {
    // The optimistic clear, then the refusal that puts the category back.
    setEntries([{ ...own, category: null }]);
    await new Promise<void>((resolve) => {
      gate.refuse = resolve;
    });
    setEntries([own]);
    return false;
  };
  return (
    <FeedbackMarker
      targetId="target-a"
      entries={entries}
      mayRate
      isBesideThumbs
      onRate={onRate}
      onRemove={vi.fn()}
    />
  );
}

describe("FeedbackMarker whose only category is cleared", () => {
  afterEach(cleanup);

  /** @scenario A cleared category stays in its editor until the save is kept */
  it("keeps the box open when the save of the cleared category is refused", async () => {
    const user = userEvent.setup();
    const gate = { refuse: () => {} };
    renderWithDesignSystem(
      <RefusedClear own={entry({ verdict: "down", category: "Wrong tone" })} gate={gate} />,
    );
    await user.click(screen.getByTestId("feedback-marker-target-a"));
    await user.clear(await screen.findByRole("textbox", { name: /category/i }));
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(screen.getByTestId("feedback-panel")).toBeVisible();
    await act(async () => gate.refuse());

    expect(await screen.findByRole("textbox", { name: /category/i })).toBeVisible();
  });
});

describe("FeedbackReadError", () => {
  afterEach(cleanup);

  /** @scenario A failed read of the verdicts says so and can be tried again */
  it("says the feedback could not be loaded and offers Retry", async () => {
    const user = userEvent.setup();
    const retryRead = vi.fn();
    renderWithDesignSystem(
      <ResultFeedbackProvider
        value={{
          index: EMPTY_FEEDBACK_INDEX,
          categories: [],
          mayRate: true,
          readError: new Error("down"),
          retryRead,
          rate: vi.fn(),
          remove: vi.fn(),
        }}
      >
        <FeedbackReadError />
      </ResultFeedbackProvider>,
    );

    expect(screen.getByRole("alert")).toHaveTextContent(/couldn't load/i);
    await user.click(screen.getByRole("button", { name: "Retry" }));

    expect(retryRead).toHaveBeenCalledTimes(1);
  });

  it("says nothing when the feedback was read", () => {
    renderWithDesignSystem(
      <ResultFeedbackProvider
        value={{
          index: EMPTY_FEEDBACK_INDEX,
          categories: [],
          mayRate: true,
          readError: null,
          retryRead: vi.fn(),
          rate: vi.fn(),
          remove: vi.fn(),
        }}
      >
        <FeedbackReadError />
      </ResultFeedbackProvider>,
    );

    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("Categories on feedback", () => {
  afterEach(cleanup);

  const renderRated = (props: { categories?: string[] } = {}) => {
    const onRate = vi.fn().mockResolvedValue(true);
    renderWithDesignSystem(
      <FeedbackThumbs
        targetId="target-a"
        entries={[entry({ verdict: "down" })]}
        categories={props.categories}
        onRate={onRate}
        onRemove={vi.fn()}
      />,
    );
    return { onRate };
  };

  /** @scenario The category box suggests the categories already used in the experiment */
  it("offers the categories used in the experiment while typing one", async () => {
    const user = userEvent.setup();
    renderRated({ categories: ["Wrong tone", "Too long"] });

    await user.click(screen.getByRole("button", { name: /thumbs down/i }));
    await screen.findByRole("textbox", { name: /category/i });

    expect(
      screen.getAllByRole("button", { name: /use category/i }).map((chip) => chip.textContent),
    ).toEqual(["Wrong tone", "Too long"]);
  });

  /** @scenario The category box suggests the categories already used in the experiment */
  it("narrows the suggestions to what is typed and fills the box from a chosen one", async () => {
    const user = userEvent.setup();
    const { onRate } = renderRated({ categories: ["Wrong tone", "Too long", "Wrong label"] });

    await user.click(screen.getByRole("button", { name: /thumbs down/i }));
    const box = await screen.findByRole("textbox", { name: /category/i });
    await user.type(box, "wrong");

    expect(
      screen.getAllByRole("button", { name: /use category/i }).map((chip) => chip.textContent),
    ).toEqual(["Wrong tone", "Wrong label"]);

    await user.click(screen.getByRole("button", { name: "Use category Wrong label" }));
    expect(box).toHaveValue("Wrong label");
    expect(screen.queryByRole("button", { name: /use category/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onRate).toHaveBeenLastCalledWith({
      verdict: "down",
      comment: undefined,
      category: "Wrong label",
    });
  });

  /** @scenario A category is saved with the verdict */
  it("saves the typed category with the verdict and closes the box", async () => {
    const user = userEvent.setup();
    const { onRate } = renderRated();

    await user.click(screen.getByRole("button", { name: /thumbs down/i }));
    await user.type(await screen.findByRole("textbox", { name: /category/i }), "Wrong tone");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(onRate).toHaveBeenLastCalledWith({
      verdict: "down",
      comment: undefined,
      category: "Wrong tone",
    });
    await waitFor(() => expect(screen.queryByTestId("feedback-panel")).not.toBeInTheDocument());
  });

  /** @scenario A typed category is saved when the box is dismissed */
  it("saves a typed category on Escape", async () => {
    const user = userEvent.setup();
    const { onRate } = renderRated();

    await user.click(screen.getByRole("button", { name: /thumbs down/i }));
    onRate.mockClear();
    await user.type(await screen.findByRole("textbox", { name: /category/i }), "Too long");
    await user.keyboard("{Escape}");

    expect(onRate).toHaveBeenCalledWith({
      verdict: "down",
      comment: undefined,
      category: "Too long",
    });
  });

  /** @scenario The category box is named by a tag icon and a label once it holds text */
  it("keeps a visible Category label on the field while it holds text", async () => {
    const user = userEvent.setup();
    renderRated();

    await user.click(screen.getByRole("button", { name: /thumbs down/i }));
    const box = await screen.findByRole("textbox", { name: /category/i });
    await user.type(box, "Too long");

    expect(box).toHaveValue("Too long");
    expect(screen.getByText("Category", { selector: "label *" })).toBeVisible();
    expect(screen.getByLabelText("Category")).toBe(box);
  });

  /** @scenario Enter that confirms an input method candidate does not save the category */
  it("does not save when Enter confirms an input method candidate", async () => {
    const user = userEvent.setup();
    const { onRate } = renderRated();

    await user.click(screen.getByRole("button", { name: /thumbs down/i }));
    onRate.mockClear();
    const box = await screen.findByRole("textbox", { name: /category/i });
    fireEvent.change(box, { target: { value: "ありがとう" } });
    fireEvent.keyDown(box, { key: "Enter", isComposing: true });

    expect(onRate).not.toHaveBeenCalled();
    expect(screen.getByTestId("feedback-panel")).toBeVisible();
  });

  /** @scenario Suggested categories cannot be picked while a save is pending */
  it("disables the suggested categories while a save is pending", async () => {
    const user = userEvent.setup();
    const onRate = vi.fn().mockReturnValue(new Promise(() => {}));
    renderWithDesignSystem(
      <FeedbackThumbs
        targetId="target-a"
        entries={[entry({ verdict: "down" })]}
        categories={["Wrong tone", "Too long"]}
        onRate={onRate}
        onRemove={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: /thumbs down/i }));
    await user.type(await screen.findByRole("textbox", { name: /category/i }), "o");
    expect(screen.getByRole("button", { name: "Use category Too long" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(screen.getByRole("button", { name: "Use category Too long" })).toBeDisabled();
  });

  /** @scenario A category that is refused says why beside the field and is not sent */
  it("says why a hidden-character category is refused and does not send it", async () => {
    const user = userEvent.setup();
    const { onRate } = renderRated();

    await user.click(screen.getByRole("button", { name: /thumbs down/i }));
    onRate.mockClear();
    const box = await screen.findByRole("textbox", { name: /category/i });
    fireEvent.change(box, { target: { value: "\u3164" } });

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Use letters, numbers or emoji; hidden characters are not allowed",
    );
    await user.click(screen.getByRole("button", { name: "Save" }));
    await user.keyboard("{Escape}");
    expect(onRate).not.toHaveBeenCalledWith(expect.objectContaining({ category: "\u3164" }));
  });

  /** @scenario Dismissing an emptied category box clears the category */
  it("saves an empty category when the emptied box is dismissed with Escape", async () => {
    const user = userEvent.setup();
    const onRate = vi.fn().mockResolvedValue(true);
    renderWithDesignSystem(
      <FeedbackThumbs
        targetId="target-a"
        entries={[entry({ verdict: "down", category: "Wrong tone" })]}
        onRate={onRate}
        onRemove={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: /thumbs down/i }));
    onRate.mockClear();
    await user.clear(await screen.findByRole("textbox", { name: /category/i }));
    await user.keyboard("{Escape}");

    expect(onRate).toHaveBeenCalledWith({ verdict: "down", comment: undefined, category: "" });
  });

  /** @scenario A category is saved with the verdict */
  it("shows the category already saved in the box", async () => {
    const user = userEvent.setup();
    renderWithDesignSystem(
      <FeedbackThumbs
        targetId="target-a"
        entries={[entry({ verdict: "down", category: "Wrong tone" })]}
        onRate={vi.fn()}
        onRemove={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: /thumbs down/i }));

    expect(await screen.findByRole("textbox", { name: /category/i })).toHaveValue("Wrong tone");
  });

  /** @scenario A category is saved with the verdict */
  it("saves with Enter in the category box", async () => {
    const user = userEvent.setup();
    const { onRate } = renderRated();

    await user.click(screen.getByRole("button", { name: /thumbs down/i }));
    await user.type(await screen.findByRole("textbox", { name: /category/i }), "Too long{Enter}");

    expect(onRate).toHaveBeenLastCalledWith({
      verdict: "down",
      comment: undefined,
      category: "Too long",
    });
  });

  /** @scenario A typed category is saved when the box is dismissed */
  it("does not save again a category typed back to what it was", async () => {
    const user = userEvent.setup();
    const onRate = vi.fn().mockResolvedValue(true);
    renderWithDesignSystem(
      <FeedbackThumbs
        targetId="target-a"
        entries={[entry({ verdict: "down", category: "Wrong tone" })]}
        onRate={onRate}
        onRemove={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: /thumbs down/i }));
    onRate.mockClear();
    const box = await screen.findByRole("textbox", { name: /category/i });
    await user.type(box, "!");
    await user.type(box, "{Backspace}");
    await user.keyboard("{Escape}");

    expect(onRate).not.toHaveBeenCalled();
  });

  /** @scenario A typed category is saved when the box is dismissed */
  it("sends a typed category along when the other thumb is pressed", async () => {
    const user = userEvent.setup();
    const { onRate } = renderRated();

    await user.click(screen.getByRole("button", { name: /thumbs down/i }));
    await user.type(await screen.findByRole("textbox", { name: /category/i }), "Too long");
    onRate.mockClear();
    fireEvent.click(screen.getByRole("button", { name: /thumbs down/i }));

    expect(onRate).toHaveBeenCalledWith({
      verdict: "down",
      comment: undefined,
      category: "Too long",
    });
  });

  /** @scenario Colleagues' categories are read in the list of people */
  it("keeps the marker beside the thumbs for the reader's own category, and counts several", () => {
    renderWithDesignSystem(
      <FeedbackMarker
        targetId="target-a"
        mayRate
        isBesideThumbs
        entries={[entry({ category: "Wrong tone" })]}
        onRate={vi.fn()}
        onRemove={vi.fn()}
      />,
    );
    expect(screen.getByTestId("feedback-marker-category")).toHaveTextContent("Wrong tone");
    cleanup();

    renderWithDesignSystem(
      <FeedbackMarker
        targetId="target-a"
        mayRate
        entries={[
          entry({ category: "Wrong tone" }),
          entry({ id: "fb-2", isOwn: false, category: "Too long" }),
        ]}
        onRate={vi.fn()}
        onRemove={vi.fn()}
      />,
    );
    expect(screen.getByTestId("feedback-marker-category")).toHaveTextContent("2");
  });

  /** @scenario Colleagues' categories are read in the list of people */
  it("shows a colleague's category in the marker's list and on its face", async () => {
    const user = userEvent.setup();
    renderWithDesignSystem(
      <FeedbackMarker
        targetId="target-a"
        mayRate
        entries={[
          entry({
            id: "fb-2",
            isOwn: false,
            author: { id: "user-ben", name: "Ben" },
            category: "Wrong tone",
          }),
        ]}
        onRate={vi.fn()}
        onRemove={vi.fn()}
      />,
    );

    expect(screen.getByTestId("feedback-marker-category")).toHaveTextContent("Wrong tone");
    await user.click(screen.getByRole("button", { name: /category wrong tone/i }));

    expect(await screen.findByTestId("feedback-entry-category")).toHaveTextContent("Wrong tone");
  });
});
