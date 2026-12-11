/**
 * @vitest-environment jsdom
 * @see specs/scenarios/scenario-run-parameters.feature
 */
import { MAX_AGENT_RUN_PARAMETERS } from "@langwatch/agent-contract";
import { INVALID_JSON_DEFAULT_MESSAGE } from "@langwatch/design-system/json-value-text";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import {
  BLANK_RUN_PARAMETER_ROW,
  type RunParameterErrors,
  type RunParameterRow,
} from "../../../model/run-parameter-rows.ts";
import { RunParametersEditor } from "../run-parameters-editor.tsx";

let latest: RunParameterRow[] = [];

function Harness({
  initial = [],
  errors,
}: {
  initial?: RunParameterRow[];
  errors?: RunParameterErrors;
}) {
  const [rows, setRows] = useState<RunParameterRow[]>(initial);
  return (
    <RunParametersEditor
      rows={rows}
      errors={errors}
      onChange={(next) => {
        latest = next;
        setRows(next);
      }}
    />
  );
}

function named(name: string): RunParameterRow {
  return { ...BLANK_RUN_PARAMETER_ROW, name };
}

afterEach(() => {
  cleanup();
  latest = [];
});

describe("RunParametersEditor", () => {
  describe("given no run parameters", () => {
    it("starts closed and shows the empty line once opened", async () => {
      const user = userEvent.setup();
      renderWithDesignSystem(<Harness />);

      await user.click(screen.getByRole("button", { name: /Run parameters/ }));

      expect(await screen.findByTestId("run-parameters-empty")).toBeVisible();
    });

    describe("when the user adds a parameter and fills its row", () => {
      it("hands back the row as typed", async () => {
        const user = userEvent.setup();
        renderWithDesignSystem(<Harness />);

        await user.click(screen.getByRole("button", { name: /Run parameters/ }));
        await user.click(await screen.findByTestId("add-run-parameter-button"));
        await user.type(screen.getByTestId("run-parameter-name-0"), "max_items");
        await user.selectOptions(screen.getByTestId("run-parameter-type-0"), "number");
        await user.type(screen.getByTestId("run-parameter-options-0"), "5, 10");
        await user.type(screen.getByTestId("run-parameter-default-0"), "10");
        await user.click(screen.getByRole("checkbox", { name: "Parameter 1 required" }));
        await user.type(screen.getByTestId("run-parameter-description-0"), "How many");

        expect(latest).toEqual([
          {
            name: "max_items",
            type: "number",
            options: "5, 10",
            defaultValue: "10",
            required: true,
            description: "How many",
          },
        ]);
      });
    });
  });

  describe("given a stored parameter", () => {
    it("opens with its row", () => {
      renderWithDesignSystem(<Harness initial={[named("world")]} />);

      expect(screen.getByTestId("run-parameter-name-0")).toHaveValue("world");
    });

    describe("when the user removes it", () => {
      it("hands back an empty list", async () => {
        const user = userEvent.setup();
        renderWithDesignSystem(<Harness initial={[named("world")]} />);

        await user.click(screen.getByTestId("remove-run-parameter-0"));

        expect(latest).toEqual([]);
        expect(screen.getByTestId("run-parameters-empty")).toBeVisible();
      });
    });

    describe("when its type becomes boolean", () => {
      it("offers true and false as the default and no options", async () => {
        const user = userEvent.setup();
        renderWithDesignSystem(<Harness initial={[named("verbose")]} />);

        await user.selectOptions(screen.getByTestId("run-parameter-type-0"), "boolean");
        await user.selectOptions(screen.getByTestId("run-parameter-default-0"), "true");

        expect(screen.getByTestId("run-parameter-options-0")).toBeDisabled();
        expect(latest[0]).toMatchObject({ type: "boolean", defaultValue: "true", options: "" });
      });
    });
  });

  describe("given a stored object default", () => {
    const account: RunParameterRow = {
      ...named("account"),
      type: "json",
      defaultValue: '{"id":12}',
    };

    /** @scenario "An authored agent's object default survives an edit of the agent" */
    it("edits it as JSON in a mono text area, and a scalar default in a one-line field", () => {
      renderWithDesignSystem(<Harness initial={[account, named("tier")]} />);

      const json = screen.getByTestId("run-parameter-default-0");
      expect(json.tagName).toBe("TEXTAREA");
      expect(json).toHaveValue('{"id":12}');
      expect(json).toHaveStyle({ fontFamily: "var(--chakra-fonts-mono)" });
      expect(json).not.toHaveAttribute("aria-invalid");
      expect(screen.getByTestId("run-parameter-default-1").tagName).toBe("INPUT");
    });

    it("shows the JSON type and takes no options", () => {
      renderWithDesignSystem(<Harness initial={[account]} />);

      expect(screen.getByTestId("run-parameter-type-0")).toHaveValue("json");
      expect(screen.getByTestId("run-parameter-options-0")).toBeDisabled();
    });

    describe("when the user leaves it unparseable", () => {
      it("marks the text area invalid and says why under it", async () => {
        const user = userEvent.setup();
        renderWithDesignSystem(<Harness initial={[account]} />);

        await user.type(screen.getByTestId("run-parameter-default-0"), "x");

        const json = screen.getByTestId("run-parameter-default-0");
        expect(json).toHaveAttribute("aria-invalid", "true");
        expect(json).toHaveAccessibleDescription(INVALID_JSON_DEFAULT_MESSAGE);
        // An icon goes with the message, so the state does not rest on red alone.
        const message = screen.getByTestId("run-parameter-json-error-0");
        expect(message.querySelector("svg")).not.toBeNull();
      });
    });
  });

  describe("given a JSON default between two scalar parameters", () => {
    /** @scenario "An authored agent's object default survives an edit of the agent" */
    it("keeps each parameter's fields, JSON box and description in its own block", () => {
      const json: RunParameterRow = { ...named("tags"), type: "json", defaultValue: "[1]" };
      renderWithDesignSystem(<Harness initial={[named("order"), json, named("tier")]} />);

      ["order", "tags", "tier"].forEach((name, index) => {
        const block = within(screen.getByTestId(`run-parameter-row-${index}`));
        expect(block.getByTestId(`run-parameter-name-${index}`)).toHaveValue(name);
        expect(block.getByTestId(`run-parameter-type-${index}`)).toBeInTheDocument();
        expect(block.getByTestId(`run-parameter-default-${index}`)).toBeInTheDocument();
        expect(block.getByTestId(`run-parameter-description-${index}`)).toBeInTheDocument();
      });
    });
  });

  describe("given a string parameter with no default", () => {
    describe("when the user types text that starts with a bracket", () => {
      it("keeps it a one-line string default", async () => {
        const user = userEvent.setup();
        renderWithDesignSystem(<Harness initial={[named("greeting")]} />);

        // "[[" is user-event's escape for a literal bracket.
        await user.type(screen.getByTestId("run-parameter-default-0"), "[[EN] Hello");

        expect(screen.getByTestId("run-parameter-default-0").tagName).toBe("INPUT");
        expect(latest[0]).toMatchObject({ type: "string", defaultValue: "[EN] Hello" });
      });
    });

    describe("when the user picks the JSON type and types an object", () => {
      it("edits the default in a JSON text area", async () => {
        const user = userEvent.setup();
        renderWithDesignSystem(<Harness initial={[named("account")]} />);

        await user.selectOptions(screen.getByTestId("run-parameter-type-0"), "json");
        // "{{" and "[[" are user-event's escapes for a literal brace and bracket.
        await user.type(screen.getByTestId("run-parameter-default-0"), '{{"ids":[[1]}');

        const json = screen.getByTestId("run-parameter-default-0");
        expect(json.tagName).toBe("TEXTAREA");
        expect(latest[0]).toMatchObject({ type: "json", defaultValue: '{"ids":[1]}' });
      });
    });
  });

  describe("given a row with a problem", () => {
    it("shows the problem on that row", () => {
      renderWithDesignSystem(
        <Harness
          initial={[named("world"), named("my-world")]}
          errors={{ rows: [void 0, "Parameter names start with a letter"] }}
        />,
      );

      expect(screen.queryByTestId("run-parameter-error-0")).not.toBeInTheDocument();
      expect(screen.getByTestId("run-parameter-error-1")).toHaveTextContent(
        "Parameter names start with a letter",
      );
    });
  });

  describe("given the limit of parameters", () => {
    /** @scenario "An agent editor holds at most twenty run parameters" */
    it("disables Add parameter", () => {
      const rows = Array.from({ length: MAX_AGENT_RUN_PARAMETERS }, (_, index) =>
        named(`p_${index}`),
      );
      renderWithDesignSystem(<Harness initial={rows} />);

      expect(screen.getByTestId("add-run-parameter-button")).toBeDisabled();
    });
  });
});
