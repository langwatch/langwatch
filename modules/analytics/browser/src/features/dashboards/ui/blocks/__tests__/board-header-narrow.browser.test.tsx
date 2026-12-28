/**
 * A board's header in real Chromium, at the widths that used to break it: jsdom lays nothing out.
 * @see modules/analytics/specs/dashboard-narrow-screens.feature
 */

import { BoardHeaderActionToken } from "@langwatch/analytics-client";
import { UiHostServicesContextProvider } from "@langwatch/browser-host/capabilities";
import { type UiLend, uiDeclarations } from "@langwatch/browser-host/declarations";
import { createUiHostServicesFromHost } from "@langwatch/browser-host/testing";
import { Button, Text } from "@langwatch/design-system/primitives";
import { Switch } from "@langwatch/design-system/switch";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { AddWidgetButton } from "../../elements/add-widget-button.tsx";
import { BoardDataFromPicker, BoardDataSourceLabel } from "../board-data-source-label.tsx";
import { BoardHeader } from "../board-header.tsx";
import { BoardPage } from "../board-page.tsx";
import { BoardPeriodControl } from "../board-period-control.tsx";
import { BoardProjectChip } from "../board-project-chip.tsx";
import { BoardScopeControl } from "../board-scope-control.tsx";

afterEach(cleanup);

const nothing = () => undefined;
const NAME = "Is my agent recommending the right products?";
const LONG_NAME = `${NAME} Weekly review for the storefront and support teams, all regions`;
const DESCRIPTION = "How often the agent's suggestions match what people buy.";
const SHORT_DESCRIPTION = "Weekly sales";
const NAMES = { project: "Storefront production", organization: "Acme Retail" };
const UNBROKEN_NAME = "Storefront".repeat(6);
const PROJECT = { id: "proj-1", slug: "storefront", name: NAMES.project };
/** A title narrower than this breaks inside its words. */
const READABLE_TITLE_PX = 120;
/** Two 24px lines and the title button's border. */
const TWO_LINES_PX = 51;
/** A description field narrower than this is too small to type in. */
const EDITABLE_TEXT_PX = 200;

type HeaderProps = ComponentProps<typeof BoardHeader>;
type Board = Omit<HeaderProps, "name" | "description" | "pointer" | "periodControl">;

const dataFromPicker = (
  <BoardDataFromPicker
    label={NAMES.project}
    current={undefined}
    currentKey={undefined}
    groupsFor={() => []}
    isOpen={false}
    isSaving={false}
    onOpenChange={nothing}
    onPick={nothing}
  />
);
const scopeControl = (props: Pick<ComponentProps<typeof BoardScopeControl>, "scope" | "lock">) => (
  <BoardScopeControl {...props} names={NAMES} onPick={nothing} />
);

const EDITABLE: Board = {
  scope: scopeControl({ scope: "PROJECT", lock: "none" }),
  onRename: nothing,
  onDescribe: nothing,
  action: <AddWidgetButton onClick={nothing} />,
};
const READ_ONLY: Board = {
  scope: scopeControl({ scope: "PROJECT", lock: "not-author" }),
  action: null,
};

const BOARDS: readonly { kind: string; board: Board }[] = [
  { kind: "an editable product board", board: EDITABLE },
  { kind: "a read-only product board", board: READ_ONLY },
  {
    kind: "an editable organization board",
    board: {
      ...EDITABLE,
      scope: scopeControl({ scope: "ORGANIZATION", lock: "none" }),
      project: dataFromPicker,
    },
  },
  {
    kind: "a read-only organization board",
    board: {
      scope: scopeControl({ scope: "ORGANIZATION", lock: "guest" }),
      action: null,
      project: <BoardDataSourceLabel name={NAMES.project} />,
    },
  },
  {
    kind: "a shared board with the project chip",
    board: {
      ...READ_ONLY,
      project: (
        <BoardProjectChip
          current={PROJECT}
          ownerProject={PROJECT}
          projects={[PROJECT]}
          onPick={nothing}
        />
      ),
    },
  },
  {
    kind: "an editable From LangWatch board",
    board: {
      isFromLangWatch: true,
      onRename: nothing,
      onDescribe: nothing,
      action: (
        <>
          <AddWidgetButton onClick={nothing} />
          <Button size="sm">Use this template</Button>
        </>
      ),
    },
  },
];
const CASES = BOARDS.flatMap(({ kind, board }) => [
  { kind, board, hasInsights: true, insights: "with the insights toggle" },
  { kind, board, hasInsights: false, insights: "without the insights toggle" },
]);

/** Drawn as the insight module draws its toggle, which this package may not import. */
function InsightsToggle() {
  return (
    <Switch size="sm" checked={false} inputProps={{ "aria-label": "Turn on daily insights" }}>
      <Text as="span" textStyle="caption" fontWeight="normal" color="fg.muted">
        Daily insights
      </Text>
    </Switch>
  );
}

const INSIGHTS_LEND: UiLend = {
  token: BoardHeaderActionToken,
  load: () => Promise.resolve({ default: InsightsToggle }),
};

async function renderHeader({
  board,
  boardWidth,
  windowWidth,
  hasInsights,
  name = NAME,
  description = DESCRIPTION,
}: {
  board: Board;
  boardWidth: number;
  windowWidth: number;
  hasInsights: boolean;
  name?: string;
  description?: string;
}) {
  await page.viewport(windowWidth, 800);
  const lends = hasInsights ? [INSIGHTS_LEND] : [];
  const services = {
    ...createUiHostServicesFromHost({
      route: () => ({ params: {}, query: {} }),
      navigate: nothing,
    }),
    declarations: uiDeclarations([{ name: "insight", installation: { capabilities: {}, lends } }]),
  };
  renderWithDesignSystem(
    <UiHostServicesContextProvider value={services}>
      <div data-testid="board" style={{ width: `${boardWidth}px` }}>
        <BoardPage
          header={
            <BoardHeader
              {...board}
              name={name}
              description={description}
              pointer={{
                boardKind: "dashboard",
                boardId: "board-1",
                boardPointerId: "board-1",
                widgetCount: 2,
              }}
              periodControl={
                <BoardPeriodControl
                  range="30d"
                  grain="auto"
                  period={{ periodStart: 0, periodEnd: 2_592_000_000, granularitySeconds: 86_400 }}
                  refresh="off"
                  onRangeChange={nothing}
                  onCustomChange={nothing}
                  onGrainChange={nothing}
                  onRefreshChange={nothing}
                  onRefreshNow={nothing}
                />
              }
            />
          }
        >
          {null}
        </BoardPage>
      </div>
    </UiHostServicesContextProvider>,
  );
  if (hasInsights) await screen.findByText("Daily insights");
  const heading = screen.getByRole("heading", { level: 1 });
  const title = heading.querySelector("button") ?? heading;
  const titleText = heading.querySelector("span") ?? heading;
  const controls = [
    ...screen
      .getByTestId("board")
      .querySelectorAll("button, label, [data-scope-locked], [aria-label^='Data from']"),
  ].filter((element) => element !== title);
  const secondRow = [
    screen.getByText(description),
    ...controls.filter((element) => /^(Data from|Project:|Period)/.test(labelOf(element) ?? "")),
  ];
  const content = screen.getByRole("region", { name: "Widgets" });
  return { title, titleText, controls, secondRow, content };
}

const rect = (element: Element) => element.getBoundingClientRect();
/** Whether the line clamp hides part of the text. */
const isShortened = (element: Element) => element.scrollHeight > element.clientHeight;
const labelOf = (element: Element) => element.getAttribute("aria-label") ?? element.textContent;

/** Every pair of separate elements that share pixels, by name; half a pixel is rounding. */
function overlaps(elements: readonly Element[]) {
  return elements.flatMap((first, index) =>
    elements.slice(index + 1).flatMap((second) => {
      if (first.contains(second) || second.contains(first)) return [];
      const [a, b] = [rect(first), rect(second)];
      const isApart =
        a.right <= b.left + 0.5 ||
        b.right <= a.left + 0.5 ||
        a.bottom <= b.top + 0.5 ||
        b.bottom <= a.top + 0.5;
      return isApart ? [] : [`${labelOf(first)} / ${labelOf(second)}`];
    }),
  );
}

/** Every element that leaves the board's content column, by name. */
function outside({ elements, content }: { elements: readonly Element[]; content: Element }) {
  const column = rect(content);
  return elements
    .filter(
      (element) =>
        rect(element).left < column.left - 0.5 || rect(element).right > column.right + 0.5,
    )
    .map(labelOf);
}

/** Every element with an icon drawn smaller than the size it asks for, by name. */
function squeezedIcons(elements: readonly Element[]) {
  return elements
    .filter((element) =>
      [...element.querySelectorAll("svg")].some(
        (icon) => rect(icon).width < Number(icon.getAttribute("width")) - 0.5,
      ),
    )
    .map(labelOf);
}

/** Every element that starts a line away from the column's left edge, by name. */
function indented({ elements, content }: { elements: readonly Element[]; content: Element }) {
  return elements
    .filter((element, index) => {
      const previous = elements[index - 1];
      const isLineStart = !previous || rect(element).top >= rect(previous).bottom - 0.5;
      return isLineStart && Math.abs(rect(element).left - rect(content).left) > 0.5;
    })
    .map(labelOf);
}

/** Soft checks, so one run names every way a header breaks. */
function expectUsable({
  title,
  controls,
  secondRow,
  content,
}: Awaited<ReturnType<typeof renderHeader>>) {
  expect.soft(rect(title).width).toBeGreaterThanOrEqual(READABLE_TITLE_PX);
  expect.soft(rect(title).height).toBeLessThanOrEqual(TWO_LINES_PX);
  expect.soft(overlaps([title, ...controls])).toEqual([]);
  expect.soft(outside({ elements: [title, ...controls], content })).toEqual([]);
  expect.soft(squeezedIcons(controls)).toEqual([]);
  expect.soft(indented({ elements: secondRow, content })).toEqual([]);
}

describe("given a board about 250px wide in a 1280px window", () => {
  /** @scenario "The board header stays usable when the board is narrow" */
  it.each(CASES)("keeps $kind usable $insights", async ({ board, hasInsights }) => {
    expectUsable(await renderHeader({ board, hasInsights, boardWidth: 250, windowWidth: 1280 }));
  });

  describe("when the name is too long for two lines", () => {
    /** @scenario "A long board name stays reachable when the header shortens it" */
    it("opens the full name in the rename field for a reader who may rename", async () => {
      const header = await renderHeader({
        board: EDITABLE,
        hasInsights: true,
        boardWidth: 250,
        windowWidth: 1280,
        name: LONG_NAME,
      });
      expectUsable(header);
      expect(isShortened(header.titleText)).toBe(true);

      await userEvent.click(header.title);

      expect(await screen.findByRole("textbox", { name: "Dashboard name" })).toHaveValue(LONG_NAME);
    });

    /** @scenario "A long board name stays reachable when the header shortens it" */
    it("names the board in full on hover for any other reader", async () => {
      const header = await renderHeader({
        board: READ_ONLY,
        hasInsights: true,
        boardWidth: 250,
        windowWidth: 1280,
        name: LONG_NAME,
      });

      expectUsable(header);
      expect(isShortened(header.titleText)).toBe(true);
      expect(header.title).toHaveAttribute("title", LONG_NAME);
    });
  });
});

describe("given a board about 250px wide with a guest's scope badge", () => {
  const renderBadge = async (names: typeof NAMES) => {
    const header = await renderHeader({
      board: {
        scope: (
          <BoardScopeControl scope="ORGANIZATION" lock="guest" names={names} onPick={nothing} />
        ),
        action: null,
      },
      hasInsights: true,
      boardWidth: 250,
      windowWidth: 1280,
    });
    const badge = header.controls.find((element) => element.matches("[data-scope-locked]"));
    const label = badge?.lastChild;
    if (!badge || !label) throw new Error("The header shows no scope badge");
    return { header, badge, label };
  };

  /** @scenario "A long organization or project name stays inside the scope badge" */
  it.each([
    { kind: "organization", names: { ...NAMES, organization: UNBROKEN_NAME } },
    { kind: "project", names: { ...NAMES, project: UNBROKEN_NAME } },
  ])("keeps a long $kind name inside the badge", async ({ names }) => {
    const { header, badge, label } = await renderBadge(names);
    const text = document.createRange();
    text.selectNodeContents(label);
    const [inner, outer] = [text.getBoundingClientRect(), rect(badge)];

    expectUsable(header);
    expect(inner.left).toBeGreaterThanOrEqual(outer.left);
    expect(inner.right).toBeLessThanOrEqual(outer.right + 0.5);
    expect(inner.top).toBeGreaterThanOrEqual(outer.top - 0.5);
    expect(inner.bottom).toBeLessThanOrEqual(outer.bottom + 0.5);
  });

  /** @scenario "A long organization or project name stays inside the scope badge" */
  it("keeps the badge the size of its bare text for short names", async () => {
    const { badge, label } = await renderBadge({ organization: "Acme", project: "Shop" });
    const { width, height } = rect(badge);

    badge.replaceChild(document.createTextNode(label.textContent ?? ""), label);

    expect(width).toBeCloseTo(rect(badge).width, 0);
    expect(height).toBeCloseTo(rect(badge).height, 0);
  });
});

describe("given a board in a 390px wide window", () => {
  /** @scenario "The board header stays usable on a 390px wide screen" */
  it.each(CASES)("keeps $kind usable $insights", async ({ board, hasInsights }) => {
    expectUsable(await renderHeader({ board, hasInsights, boardWidth: 390, windowWidth: 390 }));
  });

  describe("when the reader opens a long description to edit it", () => {
    /** @scenario "Editing a long description keeps the period control below the field" */
    it("keeps the period control below a field as wide as the text", async () => {
      const { controls } = await renderHeader({
        board: EDITABLE,
        hasInsights: true,
        boardWidth: 390,
        windowWidth: 390,
      });
      const description = screen.getByRole("button", { name: DESCRIPTION });
      const period = controls.find((element) => labelOf(element)?.startsWith("Period"));
      if (!period) throw new Error("The header shows no period control");
      const textBox = rect(description);
      expect(rect(period).top).toBeGreaterThanOrEqual(textBox.bottom);

      await userEvent.click(description);

      const field = rect(await screen.findByRole("textbox", { name: "Dashboard description" }));
      expect(rect(period).top).toBeGreaterThanOrEqual(field.bottom);
      expect(rect(period).left).toBeCloseTo(field.left, 0);
      expect(field.width).toBeCloseTo(textBox.width, 0);
    });
  });
});

describe("given a narrow board with a short description", () => {
  describe("when the reader opens the description to edit it", () => {
    /** @scenario "Editing a short description leaves room to type and keeps the controls on their line" */
    it.each([
      { boardWidth: 250, windowWidth: 1280, project: undefined, dataFrom: "without Data from" },
      { boardWidth: 250, windowWidth: 1280, project: dataFromPicker, dataFrom: "with Data from" },
      { boardWidth: 390, windowWidth: 390, project: undefined, dataFrom: "without Data from" },
      { boardWidth: 390, windowWidth: 390, project: dataFromPicker, dataFrom: "with Data from" },
    ])(
      "keeps the field wide and the controls on their line at $boardWidth px $dataFrom",
      async ({ boardWidth, windowWidth, project }) => {
        const { controls, content } = await renderHeader({
          board: { ...EDITABLE, project },
          hasInsights: true,
          boardWidth,
          windowWidth,
          description: SHORT_DESCRIPTION,
        });
        const rowControls = controls.filter((element) =>
          /^(Data from|Period)/.test(labelOf(element) ?? ""),
        );
        expect(rowControls).toHaveLength(project ? 2 : 1);
        const placesBeside = (text: Element) =>
          rowControls.map((element) => ({
            control: labelOf(element),
            isBelowText: rect(element).top >= rect(text).bottom - 0.5,
            left: Math.round(rect(element).left),
          }));
        const minimum = Math.min(EDITABLE_TEXT_PX, rect(content).width) - 0.5;
        const description = screen.getByRole("button", { name: SHORT_DESCRIPTION });
        const placesBefore = placesBeside(description);
        expect(rect(description).width).toBeGreaterThanOrEqual(minimum);

        await userEvent.click(description);

        const field = await screen.findByRole("textbox", { name: "Dashboard description" });
        expect(rect(field).width).toBeGreaterThanOrEqual(minimum);
        expect(placesBeside(field)).toEqual(placesBefore);
      },
    );
  });
});

describe("given a board at desktop width", () => {
  /** @scenario "A wide board keeps its header on one line" */
  it("keeps the title and the actions on one line, the actions at the right edge", async () => {
    const { title, content } = await renderHeader({
      board: EDITABLE,
      hasInsights: true,
      boardWidth: 1040,
      windowWidth: 1280,
    });
    const addWidget = rect(screen.getByRole("button", { name: "Add a widget" }));
    const middle = (box: DOMRect) => (box.top + box.bottom) / 2;

    expect(rect(title).left).toBeCloseTo(rect(content).left, 0);
    expect(Math.abs(middle(rect(title)) - middle(addWidget))).toBeLessThan(2);
    expect(addWidget.right).toBeCloseTo(rect(content).right, 0);
  });
});
