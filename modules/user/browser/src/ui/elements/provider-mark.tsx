import { ClaudeMark } from "@langwatch/design-system/claude-mark";
import { GitHubIcon, MicrosoftIcon } from "@langwatch/design-system/icons";
import { Box } from "@langwatch/design-system/primitives";
import { KeyRound } from "lucide-react";
import type { ReactNode } from "react";

const MARK_SIZE = 16;

/** A provider the design system has no mark for gets the neutral key, as on the sign-in rail. */
const MARKS: Readonly<Record<string, ReactNode>> = {
  github: <GitHubIcon size={MARK_SIZE} />,
  "azure-ad": <MicrosoftIcon />,
  microsoft: <MicrosoftIcon />,
  claude: <ClaudeMark size={`${MARK_SIZE}px`} />,
};

export function ProviderMark({ provider }: { provider: string }) {
  return (
    <Box
      boxSize={`${MARK_SIZE}px`}
      display="flex"
      alignItems="center"
      justifyContent="center"
      color="fg"
      css={{ "& > svg": { width: "100%", height: "100%" } }}
      data-testid={`provider-mark-${provider}`}
    >
      {MARKS[provider] ?? <KeyRound size={MARK_SIZE} />}
    </Box>
  );
}
