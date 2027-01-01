/**
 * @vitest-environment jsdom
 * The value screen with LangWatch Models offered: the fifth card, its place in the pick order,
 * and the cards fixed once the question has typed.
 * Spec: specs/features/onboarding/guided-welcome-takeover.feature
 */
import { DesignSystemProvider } from "@langwatch/design-system/provider";
import type { GuidedPath } from "@langwatch/onboarding-contract";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

vi.mock("react-contextual-analytics", () => ({
  useAnalytics: () => ({ emit: vi.fn() }),
}));

import { ValueScreen } from "../value-screen.tsx";

function ui({
  modelsOffered,
  initialPicks,
  onNext = vi.fn(),
}: {
  modelsOffered?: boolean;
  initialPicks?: GuidedPath[];
  onNext?: (paths: GuidedPath[]) => void;
}) {
  return (
    <DesignSystemProvider forcedTheme="light">
      <ValueScreen
        firstName="Rogerio"
        target="ACME"
        fading={false}
        onNext={onNext}
        {...(modelsOffered === undefined ? {} : { modelsOffered })}
        {...(initialPicks ? { initialPicks } : {})}
      />
    </DesignSystemProvider>
  );
}

/** The declarations the card's generated class carries, read from the document's style tags. */
function declarationsOf(element: HTMLElement): Map<string, string> {
  const css = [...document.querySelectorAll("style")].map((tag) => tag.textContent).join("\n");
  const rule = element.className
    .split(" ")
    .flatMap((name) => [...css.matchAll(new RegExp(`\\.${name}\\{([^}]*)\\}`, "g"))])
    .map((match) => match[1] ?? "")
    .join(";");
  return new Map(
    rule
      .split(";")
      .filter((line) => line.includes(":"))
      .map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 1)]),
  );
}

const typeOut = () =>
  act(() => {
    vi.advanceTimersByTime(20_000);
  });
const card = (title: string) => screen.getByRole("button", { name: title });
const order = (id: string) => screen.getByTestId(`pick-order-${id}`);
const cardTitles = () =>
  within(screen.getByTestId("value-cards"))
    .getAllByRole("button")
    .map((button) => button.getAttribute("aria-label"));

describe("ValueScreen with LangWatch Models", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  /** @scenario "LangWatch Models is a fifth card when both flags are on" */
  it("adds a fifth card, last, tagged New, across the full width, with its description", () => {
    render(ui({ modelsOffered: true }));
    typeOut();
    expect(cardTitles()).toEqual([
      "Evals & LLM Ops",
      "Coding Agent Tracking",
      "Gateway",
      "Governance",
      "LangWatch Models",
    ]);
    const models = card("LangWatch Models");
    expect(within(models).getByText("New")).toBeInTheDocument();
    expect(within(models).getByText("LangWatch's own judge, eval and PII models")).toBeVisible();
    expect(models).toHaveAttribute("aria-pressed", "false");
    expect(declarationsOf(models).get("grid-column")).toBe("1/-1");
    expect(declarationsOf(card("Gateway")).get("grid-column")).toBeUndefined();
  });

  /** @scenario "With either flag off, or while the flags load, the value and provider screens are as before" */
  it("shows the four cards when Models is not offered", () => {
    render(ui({}));
    typeOut();
    expect(cardTitles()).toEqual([
      "Evals & LLM Ops",
      "Coding Agent Tracking",
      "Gateway",
      "Governance",
    ]);
    expect(screen.queryByText("New")).not.toBeInTheDocument();
  });

  /** @scenario "With either flag off, or while the flags load, the value and provider screens are as before" */
  it("renders each of the four titles as a bare paragraph, with no wrapper", () => {
    render(ui({}));
    typeOut();
    for (const title of cardTitles()) {
      const p = screen.getByText(title ?? "");
      expect(p.tagName).toBe("P");
      expect(p.nextElementSibling?.tagName).toBe("P");
      expect(p.parentElement?.tagName).toBe("DIV");
      expect(p.parentElement?.children).toHaveLength(2);
    }
  });

  /** @scenario "A flag that answers after the question is typed does not change the cards" */
  it("keeps the cards as they were when the flags answer after the typing ends", () => {
    const { rerender } = render(ui({ modelsOffered: false }));
    typeOut();
    rerender(ui({ modelsOffered: true }));
    expect(cardTitles()).toHaveLength(4);
  });

  /** @scenario "A flag that answers after the question is typed does not change the cards" */
  it("keeps the fifth card when the flags go off after the typing ends", () => {
    const { rerender } = render(ui({ modelsOffered: true }));
    typeOut();
    rerender(ui({ modelsOffered: false }));
    expect(cardTitles()).toHaveLength(5);
  });

  /** @scenario "A flag that answers after the question is typed does not change the cards" */
  it("takes a flag that answered while the question was still typing", () => {
    const { rerender } = render(ui({ modelsOffered: false }));
    rerender(ui({ modelsOffered: true }));
    typeOut();
    expect(cardTitles()).toHaveLength(5);
  });

  /** @scenario "Models takes its place in the pick order" */
  it.each([
    {
      name: "first",
      picks: ["LangWatch Models", "Gateway"],
      expected: { models: "1", gateway: "2" },
    },
    {
      name: "in the middle",
      picks: ["Gateway", "LangWatch Models", "Governance"],
      expected: { gateway: "1", models: "2", governance: "3" },
    },
    {
      name: "last",
      picks: ["Gateway", "LangWatch Models"],
      expected: { gateway: "1", models: "2" },
    },
    { name: "alone", picks: ["LangWatch Models"], expected: { models: "1" } },
  ])("numbers Models $name", ({ picks, expected }) => {
    render(ui({ modelsOffered: true }));
    typeOut();
    for (const title of picks) fireEvent.click(card(title));
    for (const [id, number] of Object.entries(expected)) {
      expect(order(id)).toHaveTextContent(number);
    }
    expect(order("llmops")).toHaveTextContent("");
  });

  /** @scenario "Models takes its place in the pick order" */
  it("hands the picks over in the order they were made", () => {
    const onNext = vi.fn();
    render(ui({ modelsOffered: true, onNext }));
    typeOut();
    fireEvent.click(card("LangWatch Models"));
    fireEvent.click(card("Evals & LLM Ops"));
    fireEvent.click(screen.getByTestId("takeover-next"));
    expect(onNext).toHaveBeenCalledWith(["models", "llmops"]);
  });

  /** @scenario "Models takes its place in the pick order" */
  it("keeps showing a card that was already picked when the screen is resumed", () => {
    render(ui({ initialPicks: ["models"] }));
    typeOut();
    expect(card("LangWatch Models")).toHaveAttribute("aria-pressed", "true");
  });

  /** @scenario "The value cards stack in one column on a narrow screen" */
  it.each([true, false])(
    "lays the cards in one column, and two to a row only from the medium breakpoint (offered: %s)",
    (modelsOffered) => {
      render(ui({ modelsOffered }));
      typeOut();
      const grid = screen.getByTestId("value-cards");
      const css = [...document.querySelectorAll("style")].map((tag) => tag.textContent).join("\n");
      const classes = grid.className.split(" ").filter(Boolean);
      const plain = classes.flatMap((name) =>
        [...css.matchAll(new RegExp(`\\.${name}\\{([^}]*)\\}`, "g"))].map((m) => m[1] ?? ""),
      );
      const inMedia = classes.flatMap((name) =>
        [...css.matchAll(new RegExp(`@media[^{]*\\{\\s*\\.${name}\\{([^}]*)\\}`, "g"))].map(
          (m) => m[1] ?? "",
        ),
      );
      expect(plain.join(";")).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)(;|$)/);
      expect(inMedia.join(";")).toMatch(
        /grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/,
      );
    },
  );

  /** @scenario "The value screen says what to do while nothing is picked" */
  it("hints to pick at least one while nothing is picked, and drops the hint with the first pick", () => {
    render(ui({ modelsOffered: true }));
    typeOut();
    expect(screen.getByTestId("value-hint")).toHaveTextContent("Pick at least one to continue.");
    fireEvent.click(card("Governance"));
    expect(screen.queryByTestId("value-hint")).not.toBeInTheDocument();
    fireEvent.click(card("Governance"));
    expect(screen.getByTestId("value-hint")).toBeInTheDocument();
  });
});
