// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/** Spec: specs/observability/ai-error-content.feature */
import { ProviderSignInError } from "@langwatch/enterprise-governance-contract";
import { holdsForeignText } from "@langwatch/observability";
import { describe, expect, it } from "vitest";

describe("given a provider that refuses our sign-in", () => {
  /** @scenario "An HTTP error of our own keeps its sentence" */
  it("lets the log keep our sentence, plain and wrapped", () => {
    const refused = new ProviderSignInError("The workspace refused the credentials (HTTP 401)", {
      reason: "refused",
      status: 401,
    });

    expect(holdsForeignText(refused)).toBe(false);
    expect(holdsForeignText(new Error("The pull stopped", { cause: refused }))).toBe(false);
  });
});
