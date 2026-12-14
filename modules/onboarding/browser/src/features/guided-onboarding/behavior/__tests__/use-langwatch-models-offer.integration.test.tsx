/**
 * @vitest-environment jsdom
 * @see specs/features/onboarding/guided-welcome-takeover.feature
 */
import { cleanup, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

const deployment = vi.hoisted(() => ({ isSaaS: true }));
const flagAnswers = vi.hoisted(
  (): Record<string, { enabled: boolean; isLoading: boolean }> => ({}),
);
const flagReads = vi.hoisted(() => vi.fn());

vi.mock("@langwatch/browser-host/capabilities", () => ({
  useUiDeployment: () => deployment,
}));

vi.mock("@langwatch/feature-flag-client", () => ({
  useFeatureFlag: (
    token: { name: string },
    options: { organizationId: string | undefined; enabled?: boolean },
  ) => {
    flagReads(token.name, options);
    return options.enabled === false
      ? { enabled: false, isLoading: false }
      : (flagAnswers[token.name] ?? { enabled: false, isLoading: false });
  },
}));

import { LangwatchModelsOfferGate } from "../../ui/takeover/langwatch-models-offer-gate.tsx";
import { useLangwatchModelsOffer } from "../use-langwatch-models-offer.ts";

const AREA = "release_ui_models_enabled";
const CARD = "release_onboarding_models_card";

function offer(organizationId: string | null = "org_1") {
  return renderHook(() => useLangwatchModelsOffer({ organizationId: organizationId ?? undefined }))
    .result.current;
}

describe("useLangwatchModelsOffer", () => {
  beforeEach(() => {
    deployment.isSaaS = true;
    for (const key of Object.keys(flagAnswers)) delete flagAnswers[key];
    flagReads.mockClear();
  });
  afterEach(cleanup);

  /** @scenario "Both flags are needed, and they are read for the new organization" */
  it("offers Models only when both flags are on, read for the organization", () => {
    flagAnswers[AREA] = { enabled: true, isLoading: false };
    flagAnswers[CARD] = { enabled: true, isLoading: false };
    expect(offer()).toEqual({
      offered: true,
      areaAvailable: true,
      isLoading: false,
      areaLoading: false,
    });
    expect(flagReads).toHaveBeenCalledWith(
      AREA,
      expect.objectContaining({ organizationId: "org_1", enabled: true }),
    );
  });

  /** @scenario "With either flag off, or while the flags load, the value and provider screens are as before" */
  it("does not offer Models when either flag is off, and still reports the area", () => {
    flagAnswers[AREA] = { enabled: true, isLoading: false };
    expect(offer()).toEqual({
      offered: false,
      areaAvailable: true,
      isLoading: false,
      areaLoading: false,
    });
    flagAnswers[AREA] = { enabled: false, isLoading: false };
    flagAnswers[CARD] = { enabled: true, isLoading: false };
    expect(offer()).toEqual({
      offered: false,
      areaAvailable: false,
      isLoading: false,
      areaLoading: false,
    });
  });

  /** @scenario "With either flag off, or while the flags load, the value and provider screens are as before" */
  it("reads as off while the flags load", () => {
    flagAnswers[AREA] = { enabled: false, isLoading: true };
    flagAnswers[CARD] = { enabled: false, isLoading: true };
    expect(offer()).toEqual({
      offered: false,
      areaAvailable: false,
      isLoading: true,
      areaLoading: true,
    });
  });

  /** @scenario "Both flags are needed, and they are read for the new organization" */
  it("asks nothing and answers off with no organization", () => {
    flagAnswers[AREA] = { enabled: true, isLoading: false };
    flagAnswers[CARD] = { enabled: true, isLoading: false };
    expect(offer(null)).toEqual({
      offered: false,
      areaAvailable: false,
      isLoading: false,
      areaLoading: false,
    });
    expect(flagReads).toHaveBeenCalledWith(AREA, expect.objectContaining({ enabled: false }));
  });

  /** @scenario "A self-hosted install never sees LangWatch Models" */
  it("never offers Models on a self-hosted install, whatever the flags say", () => {
    deployment.isSaaS = false;
    flagAnswers[AREA] = { enabled: true, isLoading: false };
    flagAnswers[CARD] = { enabled: true, isLoading: false };
    expect(offer()).toEqual({
      offered: false,
      areaAvailable: false,
      isLoading: false,
      areaLoading: false,
    });
    for (const [, options] of flagReads.mock.calls) {
      expect(options).toEqual(expect.objectContaining({ enabled: false }));
    }
  });
});

describe("LangwatchModelsOfferGate", () => {
  beforeEach(() => {
    for (const key of Object.keys(flagAnswers)) delete flagAnswers[key];
    flagReads.mockClear();
  });
  afterEach(cleanup);

  /** @scenario "A self-hosted install never sees LangWatch Models" */
  it("reads no flag at all on a self-hosted install", () => {
    deployment.isSaaS = false;
    render(
      <LangwatchModelsOfferGate organizationId="org_1">
        {(value) => <span data-testid="offer">{String(value.offered)}</span>}
      </LangwatchModelsOfferGate>,
    );
    expect(screen.getByTestId("offer")).toHaveTextContent("false");
    expect(flagReads).not.toHaveBeenCalled();
  });

  /** @scenario "Both flags are needed, and they are read for the new organization" */
  it("hands the cloud's answer to its children", () => {
    deployment.isSaaS = true;
    flagAnswers[AREA] = { enabled: true, isLoading: false };
    flagAnswers[CARD] = { enabled: true, isLoading: false };
    render(
      <LangwatchModelsOfferGate organizationId="org_1">
        {(value) => <span data-testid="offer">{String(value.offered)}</span>}
      </LangwatchModelsOfferGate>,
    );
    expect(screen.getByTestId("offer")).toHaveTextContent("true");
  });

  /** @scenario "A resumed landing on models waits for the flag, and no other path waits" */
  it("reports the area's own loading apart from the card's", () => {
    flagAnswers[AREA] = { enabled: true, isLoading: false };
    flagAnswers[CARD] = { enabled: false, isLoading: true };
    expect(offer()).toEqual({
      offered: false,
      areaAvailable: true,
      isLoading: true,
      areaLoading: false,
    });
  });
});
