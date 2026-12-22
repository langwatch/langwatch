/** Real-Chromium lane: header layout, and the sidebar's layout, pointer and keyboard. */

import { defineBrowserVitestConfig } from "@langwatch/vitest-config/browser";
import { mergeConfig } from "vitest/config";

// Found one after the other on a cold cache, the two are bundled apart, and the hooks then refuse
// the transport as another copy's client.
export default mergeConfig(defineBrowserVitestConfig(), {
  optimizeDeps: {
    include: ["@langwatch/browser > @trpc/client", "@langwatch/api > @trpc/react-query"],
  },
});
