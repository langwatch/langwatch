/**
 * @vitest-environment jsdom
 *
 * The evaluator pages hand the address to the editor monitor lends.
 * @see modules/evaluator/specs/evaluator-page.feature
 */
import {
  UiHostServicesContextProvider,
  type UiHostServices,
} from "@langwatch/browser-host/capabilities";
import { uiDeclarations } from "@langwatch/browser-host/declarations";
import { createUiHostServicesFromHost } from "@langwatch/browser-host/testing";
import { type EvaluatorEditorPageProps, EvaluatorEditorPageToken } from "@langwatch/monitor-client";
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import EvaluatorPageScreen from "../evaluator-page.screen.tsx";
import { FakeEvaluatorHost, renderWithEvaluatorHost } from "./testing.tsx";

function EditorDouble(props: EvaluatorEditorPageProps) {
  return <output data-testid="lent-editor">{JSON.stringify(props)}</output>;
}

const SERVICES: UiHostServices = {
  ...createUiHostServicesFromHost({
    route: () => ({ params: {}, query: {} }),
    navigate: () => void 0,
  }),
  declarations: uiDeclarations([
    {
      name: "monitor",
      installation: {
        capabilities: {},
        lends: [{ token: EvaluatorEditorPageToken, load: async () => ({ default: EditorDouble }) }],
      },
    },
  ]),
};

async function handedAt(address: {
  params?: Record<string, string>;
  query?: Record<string, string>;
}) {
  renderWithEvaluatorHost(
    <UiHostServicesContextProvider value={SERVICES}>
      <EvaluatorPageScreen />
    </UiHostServicesContextProvider>,
    new FakeEvaluatorHost(address),
  );
  return JSON.parse((await screen.findByTestId("lent-editor")).textContent) as unknown;
}

describe("given the evaluator pages", () => {
  /** @scenario "The page hands the address to the lent editor" */
  it("gives a new evaluator's editor the project and the template", async () => {
    expect(await handedAt({ query: { template: "polite" } })).toEqual({
      projectId: "proj-1",
      projectSlug: "web-app",
      templateId: "polite",
    });
  });

  /** @scenario "The page hands the address to the lent editor" */
  it("gives a saved evaluator's editor the project and the evaluator", async () => {
    expect(await handedAt({ params: { evaluatorId: "eval_1" } })).toEqual({
      projectId: "proj-1",
      projectSlug: "web-app",
      evaluatorId: "eval_1",
    });
  });
});
