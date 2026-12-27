/**
 * @vitest-environment jsdom
 * The reports list's "Delivery" cell: an email address wraps after its @ and before a dot.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { EmailList } from "../ui/elements/automation-table-cells.tsx";

afterEach(cleanup);

describe("EmailList", () => {
  /** @scenario "The Delivery column never breaks an email address mid-word" */
  it("offers line breaks only after the @ and before each dot", () => {
    const { container } = render(<EmailList emails={["admin@haven.localhost", "ops@acme.io"]} />);

    expect(container.textContent).toBe("admin@haven.localhost, ops@acme.io");
    // admin@ | haven | .localhost and ops@ | acme | .io
    expect(container.querySelectorAll("wbr")).toHaveLength(4);
  });
});
