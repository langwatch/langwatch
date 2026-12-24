import { ChakraProvider } from "@chakra-ui/react";
import { render, type RenderResult, type RenderOptions } from "@testing-library/react";
import type { ReactNode } from "react";

import { system } from "../system/index.ts";

export function renderWithDesignSystem(
  element: ReactNode,
  options?: Omit<RenderOptions, "wrapper">,
): RenderResult {
  if (typeof window !== "undefined" && !window.matchMedia) {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      }),
    });
  }
  if (typeof window !== "undefined" && !window.ResizeObserver) {
    // Overlays position themselves through floating-ui, which observes the
    // trigger's box. jsdom ships no ResizeObserver, and the missing global
    // surfaces as an unhandled rejection from an animation frame rather than
    // as a test failure, so the shard fails with its own summary all green.
    Object.defineProperty(window, "ResizeObserver", {
      configurable: true,
      value: class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    });
  }
  if (typeof window !== "undefined" && !Element.prototype.scrollTo) {
    // jsdom has no Element.scrollTo; a Select scrolls its content to the top on open.
    Element.prototype.scrollTo = () => undefined;
  }
  return render(element, {
    // No colour-mode provider: its style and theme script would render into the container.
    wrapper: ({ children }) => <ChakraProvider value={system}>{children}</ChakraProvider>,
    ...options,
  });
}

/**
 * The design system's own Chakra system around a test tree, for a harness that renders
 * itself rather than through `renderWithDesignSystem`. Never Chakra's `defaultSystem`.
 */
export function DesignSystemTestProvider({ children }: { children: ReactNode }) {
  return <ChakraProvider value={system}>{children}</ChakraProvider>;
}

export { installTestColourVariables, type TestColourVariables } from "./colour-variables.ts";
export { probeSearchBand, type SearchBandProbe } from "./select-list-geometry.ts";
export { installFakeTurnstile, type FakeTurnstile, type FakeTurnstileWidget } from "./turnstile.ts";
