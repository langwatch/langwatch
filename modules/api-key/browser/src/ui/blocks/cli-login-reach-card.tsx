// The approval card of a multi-organization CLI login: what it reaches, what it can do and
// how long it lasts, with the way to narrow what it reaches.

import {
  Badge,
  Box,
  Button,
  HStack,
  Text,
  VStack,
  Wrap,
} from "@langwatch/design-system/primitives";
import type { ReactNode } from "react";

import type { ReachSummary } from "../../model/cli-login-reach.ts";

export function CliLoginReachCard({
  summary,
  management,
  onChange,
}: {
  summary: ReachSummary;
  management: boolean;
  onChange: () => void;
}) {
  return (
    <Box
      borderWidth="1px"
      borderColor="border.muted"
      borderRadius="lg"
      data-testid="cli-login-reach-card"
    >
      <ReachRow
        label="Reaches"
        title={summary.title}
        detail={summary.detail}
        action={
          <Button size="xs" variant="ghost" colorPalette="orange" onClick={onChange}>
            Change
          </Button>
        }
      >
        {summary.chips.length > 0 && (
          <Wrap gap={1.5} marginTop={2}>
            {summary.chips.map((name) => (
              <Badge key={name} variant="surface" size="sm" colorPalette="gray">
                {name}
              </Badge>
            ))}
          </Wrap>
        )}
      </ReachRow>
      <ReachRow
        label="Can do"
        title="What your role allows in each organization"
        detail={
          management
            ? "Includes managing teams, members and keys where you are an admin."
            : "Reads and writes traces, evals, prompts and datasets. No managing members or billing."
        }
      />
      <ReachRow
        label="Lasts"
        title="Until you log out or revoke it"
        detail="Each organization's session limit still applies."
        isLast
      />
    </Box>
  );
}

function ReachRow({
  label,
  title,
  detail,
  action,
  isLast = false,
  children,
}: {
  label: string;
  title: string;
  detail: string;
  action?: ReactNode;
  isLast?: boolean;
  children?: ReactNode;
}) {
  return (
    <HStack
      align="start"
      gap={4}
      paddingX={4}
      paddingY={3}
      borderBottomWidth={isLast ? 0 : "1px"}
      borderColor="border.muted"
    >
      <Text textStyle="xs" color="fg.muted" width="72px" flexShrink={0} paddingTop={0.5}>
        {label}
      </Text>
      <VStack align="stretch" gap={0.5} flex={1} minWidth={0}>
        <Text textStyle="sm" fontWeight="medium" color="fg">
          {title}
        </Text>
        <Text textStyle="xs" color="fg.muted" lineHeight="tall">
          {detail}
        </Text>
        {children}
      </VStack>
      {action}
    </HStack>
  );
}
