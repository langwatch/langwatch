/** @vitest-environment jsdom */
/**
 * The license terms form: each hosted service ticks on its own. Both checkboxes once sat in one
 * `Field.Root`, which gave them one id and label, so the second's label toggled the first.
 * Spec: enterprise/modules/licensing/specs/licensing.feature
 */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import { renderWithOpsHost } from "../../../testing.tsx";
import { termsFormFrom, type TermsForm } from "../model/license-terms.ts";
import { LicenseTermsFields } from "../ui/blocks/license-terms-fields.tsx";

function Harness({ onForm }: { onForm: (form: TermsForm) => void }) {
  const [form, setForm] = useState<TermsForm>(termsFormFrom(null));
  return (
    <LicenseTermsFields
      form={form}
      onChange={(next) => {
        setForm(next);
        onForm(next);
      }}
    />
  );
}

describe("LicenseTermsFields", () => {
  /** @scenario An operator ticks and unticks a hosted service on the license terms form */
  it("ticks and unticks a hosted service", async () => {
    const seen: TermsForm[] = [];
    renderWithOpsHost(<Harness onForm={(form) => seen.push(form)} />);
    const managed = await screen.findByRole("checkbox", { name: "Managed models" });
    expect(managed).not.toBeChecked();

    fireEvent.click(managed);
    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: "Managed models" })).toBeChecked(),
    );
    expect(seen.at(-1)?.services).toEqual(["managed_models"]);

    fireEvent.click(screen.getByRole("checkbox", { name: "Managed models" }));
    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: "Managed models" })).not.toBeChecked(),
    );
    expect(seen.at(-1)?.services).toEqual([]);
  });
});
