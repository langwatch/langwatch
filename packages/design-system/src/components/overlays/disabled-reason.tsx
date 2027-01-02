/**
 * Around a control that is off: hovering or focusing it says why, with a small button that puts it
 * right where one press can. Enter presses that button, as the tooltip itself takes no focus.
 */
import type { ReactNode } from "react";

import { Box, type BoxProps, Button, Text, VStack } from "../../primitives.ts";
import { Tooltip } from "./tooltip.tsx";

export type DisabledReasonFix = Readonly<{ label: string; onFix: () => void }>;

export function DisabledReason({
  label,
  reason,
  fix,
  children,
  "data-testid": testId,
  ...rest
}: {
  /** The control's own name. */
  label: string;
  reason: string;
  fix?: DisabledReasonFix | undefined;
  children: ReactNode;
  "data-testid"?: string;
} & Pick<BoxProps, "height" | "onBlur">) {
  const content = fix ? (
    <VStack align="start" gap={1.5}>
      <Text textStyle="xs">{reason}</Text>
      <Button size="2xs" variant="subtle" onClick={fix.onFix}>
        {fix.label}
      </Button>
    </VStack>
  ) : (
    reason
  );
  const said = `${label}. ${reason}`;
  // A control that is off takes no focus or hover, so what is around it does.
  const around = {
    tabIndex: 0,
    role: "group",
    "aria-label": fix ? `${said} Press Enter: ${fix.label}.` : said,
  };
  return (
    <Tooltip content={content} interactive={!!fix} showArrow positioning={{ placement: "top" }}>
      <Box height={rest.height} data-testid={testId}>
        <Box
          borderRadius="md"
          cursor="not-allowed"
          {...around}
          onKeyDown={(event) => {
            if (event.key === "Enter") fix?.onFix();
          }}
          {...rest}
        >
          {children}
        </Box>
      </Box>
    </Tooltip>
  );
}
