/**
 * The parameter block of the run dialog: the agent's code defaults show as hints, never as values.
 * @vitest-environment jsdom
 * @see specs/features/agent-testing/run-dialog.feature
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { DeclaredParameter } from "../../../../../behavior/suites/use-run-suite.ts";
import { PARAMETER_LINE_PLACEHOLDER } from "../parameter-suggestions.ts";
import { RunParametersSection } from "../run-parameters-section.tsx";

type SectionForm = ComponentProps<typeof RunParametersSection>["form"];

const TIER: DeclaredParameter = {
  name: "tier",
  type: "string",
  options: ["free", "gold"],
  defaultValue: "free",
  source: "agent",
  agentLabel: "Typed params demo",
};

const REGION: DeclaredParameter = {
  name: "region",
  type: "string",
  required: true,
  source: "agent",
  agentLabel: "Typed params demo",
};

/** The block as the dialog renders it after "Add parameters" with nothing typed. */
function renderSection(definitions: DeclaredParameter[]) {
  const form: SectionForm = {
    parameterDefinitions: definitions,
    parameterError: null,
    parameterLine: "",
    editParameterLine: vi.fn(),
    parameterRows: [],
    showParameterRows: false,
    canLeaveParameterRows: true,
    setParameterRowsMode: vi.fn(),
    updateParameterRow: vi.fn(),
    addParameterRow: vi.fn(),
    removeParameterRow: vi.fn(),
    secretDefinitions: [],
    secretValues: {},
    setSecretValue: vi.fn(),
    hideParameters: vi.fn(),
  };
  renderWithDesignSystem(<RunParametersSection form={form} isBusy={false} />);
}

describe("<RunParametersSection/>", () => {
  afterEach(cleanup);

  describe("given a typed connector whose code defaults tier and requires region", () => {
    it("shows the code default as the placeholder and lists each parameter's shape", () => {
      renderSection([TIER, REGION]);

      const line = screen.getByTestId("run-dialog-parameter-line");
      expect(line).toHaveValue("");
      expect(line).toHaveAttribute("placeholder", "tier=free");
      expect(screen.getByTestId("run-dialog-parameter-schema-tier")).toHaveTextContent(
        "tierfree or gold, default free",
      );
      expect(screen.getByTestId("run-dialog-parameter-schema-region")).toHaveTextContent(
        "regiontext, required",
      );
    });
  });

  describe("given an agent that declares no parameters", () => {
    /** @scenario "An agent that declares no parameters keeps the free-text line" */
    it("keeps the empty free-text line and lists nothing", () => {
      renderSection([]);

      const line = screen.getByTestId("run-dialog-parameter-line");
      expect(line).toHaveValue("");
      expect(line).toHaveAttribute("placeholder", PARAMETER_LINE_PLACEHOLDER);
      expect(screen.queryByTestId("run-dialog-parameter-schema")).not.toBeInTheDocument();
    });
  });
});
