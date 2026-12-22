import { Box } from "@chakra-ui/react";
import { KeyRound } from "lucide-react";
import type { ReactNode } from "react";

import { GitHubIcon, MicrosoftIcon } from "../icons/vendor-icons.tsx";
import { ClaudeMark } from "./claude-mark.tsx";

type Mark = (size: number) => ReactNode;

function Google(size: number) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width={size} height={size}>
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
      />
    </svg>
  );
}

function GitLab(size: number) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width={size} height={size}>
      <path
        fill="#FC6D26"
        d="m23.6004 9.5927-.0337-.0862L20.3.9814a.851.851 0 0 0-.3362-.405.8748.8748 0 0 0-.9997.0539.8748.8748 0 0 0-.29.4399l-2.2055 6.748H7.5375l-2.2057-6.748a.8573.8573 0 0 0-.29-.4412.8748.8748 0 0 0-.9997-.0537.8585.8585 0 0 0-.3362.4049L.4332 9.5015l-.0325.0862a6.0657 6.0657 0 0 0 2.0119 7.0105l.0113.0087.03.0213 4.976 3.7264 2.462 1.8633 1.4995 1.1321a1.0085 1.0085 0 0 0 1.2197 0l1.4995-1.1321 2.4619-1.8633 5.006-3.7489.0125-.01a6.0682 6.0682 0 0 0 2.0094-7.003z"
      />
    </svg>
  );
}

const MARKS: Readonly<Record<string, Mark>> = {
  google: Google,
  github: (size) => <GitHubIcon size={size} />,
  gitlab: GitLab,
  "azure-ad": (size) => <MicrosoftIcon size={size} />,
  microsoft: (size) => <MicrosoftIcon size={size} />,
  claude: (size) => <ClaudeMark size={`${size}px`} />,
};

const KEY: Mark = (size) => <KeyRound size={size} />;

/**
 * A sign-in provider's own mark, by provider id. Any other provider gets the neutral key:
 * a guessed logo is worse than none. The box and the svg both take the size, because
 * WebKit draws a size-less svg flex child at 0x0.
 */
export function ProviderMark({ provider, size = 16 }: { provider: string; size?: number }) {
  return (
    <Box
      boxSize={`${size}px`}
      flexShrink={0}
      display="inline-flex"
      alignItems="center"
      justifyContent="center"
      color="fg"
      aria-hidden="true"
      data-testid={`provider-mark-${provider}`}
    >
      {(Object.hasOwn(MARKS, provider) ? MARKS[provider]! : KEY)(size)}
    </Box>
  );
}
