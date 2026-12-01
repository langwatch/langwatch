/** Everything the passkey signature approves, laid out to read top to bottom before signing. */

import { Card } from "@langwatch/design-system/card";
import { InlineCode } from "@langwatch/design-system/inline-code";
import { Box, Grid, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import type { StaffAccessApprovalView } from "@langwatch/staff-access-contract";
import type { ReactNode } from "react";

import { copyDirection } from "../../model/staff-access-copy.ts";
import { ScopeList } from "../elements/scope-list.tsx";

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <Text textStyle="bodySm" color="fg.muted">
        {label}
      </Text>
      <Box minWidth={0}>{children}</Box>
    </>
  );
}

export function RequestDetails({
  view,
  expiry,
}: {
  view: Pick<
    StaffAccessApprovalView,
    | "organizationId"
    | "organizationName"
    | "counterpartOrganizationName"
    | "copyGrant"
    | "scopes"
    | "functions"
    | "reason"
    | "machine"
    | "requestIp"
    | "requesterName"
    | "subjects"
  >;
  /** The countdown while pending, or the request's outcome once decided. */
  expiry: ReactNode;
}) {
  const direction = copyDirection(view);
  return (
    <Card padding="lg">
      <Grid templateColumns={{ base: "1fr", md: "140px minmax(0, 1fr)" }} columnGap={6} rowGap={4}>
        <Fact label="Organization">
          {view.organizationId ? (
            <HStack gap={2} wrap="wrap">
              <Text fontWeight="semibold" data-testid="staff-access-organization-name">
                {view.organizationName ?? "Unnamed organization"}
              </Text>
              <InlineCode variant="neutral">{view.organizationId}</InlineCode>
            </HStack>
          ) : (
            <Text color="fg.muted">
              {view.subjects.length > 0
                ? "None directly. See what the suspension changes below."
                : "None. This request reaches no organization."}
            </Text>
          )}
        </Fact>
        {view.subjects.length > 0 && (
          <Fact
            label={view.subjects.length === 1 ? "Account" : `Accounts (${view.subjects.length})`}
          >
            <VStack align="stretch" gap={1}>
              {view.subjects.map((subject) => (
                <HStack key={subject.userId} gap={2} wrap="wrap">
                  <Text fontWeight="semibold" data-testid="staff-access-subject-email">
                    {subject.email ?? "No email on record"}
                  </Text>
                  <InlineCode variant="neutral">{subject.userId}</InlineCode>
                </HStack>
              ))}
            </VStack>
          </Fact>
        )}
        <Fact label="Access">
          <ScopeList scopes={view.scopes} />
        </Fact>
        {view.functions.length > 0 ? (
          <Fact label="Functions">
            <Box as="ul" listStyleType="none" data-testid="staff-access-functions">
              {view.functions.map((fn) => (
                <HStack as="li" key={fn.name} gap={2} wrap="wrap" paddingY={0.5}>
                  <InlineCode variant="neutral">{fn.name}</InlineCode>
                  <Text textStyle="bodySm">{fn.title}</Text>
                </HStack>
              ))}
            </Box>
          </Fact>
        ) : null}
        {direction && (
          <Fact label="Copy">
            <Text fontWeight="semibold" data-testid="staff-access-copy-direction">
              {direction}
            </Text>
          </Fact>
        )}
        {view.copyGrant.length > 0 && (
          <Fact label="May create">
            <HStack gap={2} wrap="wrap" data-testid="staff-access-copy-grant">
              {view.copyGrant.map((permission) => (
                <InlineCode key={permission} variant="neutral">
                  {permission}
                </InlineCode>
              ))}
            </HStack>
          </Fact>
        )}
        <Fact label="Reason">
          <Text whiteSpace="pre-wrap" wordBreak="break-word" data-testid="staff-access-reason">
            {view.reason}
          </Text>
        </Fact>
        <Fact label="Agent">
          <Text>{view.requesterName}</Text>
        </Fact>
        <Fact label="Machine">
          <Text wordBreak="break-word">{view.machine}</Text>
        </Fact>
        <Fact label="Request IP">
          <Text fontFamily="mono">{view.requestIp ?? "Not recorded"}</Text>
        </Fact>
        <Fact label="Expires">{expiry}</Fact>
      </Grid>
    </Card>
  );
}
