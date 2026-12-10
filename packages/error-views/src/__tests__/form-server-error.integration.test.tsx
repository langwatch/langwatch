/**
 * The whole-form slot shows a refusal written after the first render. The form object is stable,
 * so a slot that reads it through its prop is never re-rendered under the React Compiler.
 * @vitest-environment jsdom
 */
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useForm } from "react-hook-form";
import { afterEach, describe, expect, it } from "vitest";
import "@testing-library/jest-dom/vitest";

import { FormServerError } from "../views.tsx";

afterEach(cleanup);

function RefusedForm() {
  const form = useForm<{ name: string }>({ defaultValues: { name: "" } });
  return (
    <form>
      <FormServerError form={form} />
      <button
        type="button"
        onClick={() =>
          form.setError("root.serverError", { type: "server", message: "Refused by the server" })
        }
      >
        Save
      </button>
    </form>
  );
}

describe("FormServerError", () => {
  describe("when a refusal lands in the whole-form slot after the first render", () => {
    it("shows it", async () => {
      const user = userEvent.setup();
      renderWithDesignSystem(<RefusedForm />);
      expect(screen.queryByRole("alert")).toBeNull();

      await user.click(screen.getByRole("button", { name: "Save" }));

      expect(await screen.findByRole("alert")).toHaveTextContent("Refused by the server");
    });
  });
});
