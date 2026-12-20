import { ClaudeMark } from "@langwatch/design-system/claude-button";
import { Box } from "@langwatch/design-system/primitives";
import type { SignInMethod } from "@langwatch/identity-contract";
import { Fingerprint, KeyRound, Mail } from "lucide-react";
import type { ReactNode } from "react";

import { Google } from "./google-icon.tsx";

/**
 * Edge of a provider mark, in px. The box and the svg inside it both take it:
 * WebKit draws a size-less svg flex child at 0x0.
 */
export const BRAND_MARK_SIZE = 18;

/**
 * The mark on a method's button. A recognized provider gets its own — what
 * someone scanning the screen looks for. Everything else gets the same
 * neutral key: a guessed logo is worse than none.
 */
const BRAND_ICONS: Record<string, ReactNode> = {
  google: <Google size={BRAND_MARK_SIZE} />,
  github: <GitHub size={BRAND_MARK_SIZE} />,
  "azure-ad": <Microsoft size={BRAND_MARK_SIZE} />,
  microsoft: <Microsoft size={BRAND_MARK_SIZE} />,
  claude: <ClaudeMark size={`${BRAND_MARK_SIZE}px`} />,
};

export function SignInMethodIcon({ method }: { method: SignInMethod }) {
  if (method.kind === "password") return <Mail size={18} />;
  if (method.kind === "passkey") return <Fingerprint size={18} />;

  const brand = BRAND_ICONS[method.id];
  if (!brand) return <KeyRound size={18} />;

  return (
    <Box
      boxSize={`${BRAND_MARK_SIZE}px`}
      display="flex"
      alignItems="center"
      data-testid="sign-in-method-mark"
    >
      {brand}
    </Box>
  );
}

export function GitHub({ size }: { size: number }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 98 96" width={size} height={size}>
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M48.854 0C21.839 0 0 22 0 49.217c0 21.756 13.993 40.172 33.405 46.69 2.427.49 3.316-1.059 3.316-2.362 0-1.141-.08-5.052-.08-9.127-13.59 2.934-16.42-5.867-16.42-5.867-2.184-5.704-5.42-7.17-5.42-7.17-4.448-3.015.324-3.015.324-3.015 4.934.326 7.523 5.052 7.523 5.052 4.367 7.496 11.404 5.378 14.235 4.074.404-3.178 1.699-5.378 3.074-6.6-10.839-1.141-22.243-5.378-22.243-24.283 0-5.378 1.94-9.778 5.014-13.2-.485-1.222-2.184-6.275.486-13.038 0 0 4.125-1.304 13.426 5.052a46.97 46.97 0 0112.214-1.63c4.125 0 8.33.571 12.213 1.63 9.302-6.356 13.427-5.052 13.427-5.052 2.67 6.763.97 11.816.485 13.038 3.155 3.422 5.015 7.822 5.015 13.2 0 18.905-11.404 23.06-22.324 24.283 1.78 1.548 3.316 4.481 3.316 9.126 0 6.6-.08 11.897-.08 13.526 0 1.304.89 2.853 3.316 2.364 19.412-6.52 33.405-24.935 33.405-46.691C97.707 22 75.788 0 48.854 0z"
        clipRule="evenodd"
      ></path>
    </svg>
  );
}

export function Microsoft({ size }: { size: number }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 21 21"
      width={size}
      height={size}
      fill="none"
    >
      <rect x="0" y="0" width="10" height="10" fill="#F25022" />
      <rect x="11" y="0" width="10" height="10" fill="#7FBA00" />
      <rect x="0" y="11" width="10" height="10" fill="#00A4EF" />
      <rect x="11" y="11" width="10" height="10" fill="#FFB900" />
    </svg>
  );
}
