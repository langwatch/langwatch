/**
 * First-touch attribution capture, the WRITE half of `./attribution`. Mounted at the
 * application's outermost provider position and run during its first render, before any child
 * renders or runs an effect, so a redirect can never drop the landing URL's query first.
 */

import { useState } from "react";

import { captureFirstTouch } from "./attribution.ts";

export function useAttributionCapture(): void {
  useState(captureFirstTouch);
}
