/** Real-Chromium lane: the Models screens as a person sees them, laid out and painted. */

import { fileURLToPath } from "node:url";

import { defineBrowserVitestConfig } from "@langwatch/vitest-config/browser";
import { mergeConfig } from "vitest/config";

export default mergeConfig(defineBrowserVitestConfig({ setupFiles: ["./vitest.setup.ts"] }), {
  resolve: {
    alias: {
      "@langwatch/authz-contract": fileURLToPath(
        new URL("../../authz/contract/src/index.ts", import.meta.url),
      ),
      "@langwatch/gateway-contract": fileURLToPath(
        new URL("../contract/src/index.ts", import.meta.url),
      ),
      "@langwatch/model-provider-contract": fileURLToPath(
        new URL("../../model-provider/contract/src/index.ts", import.meta.url),
      ),
    },
  },
});
