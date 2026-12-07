/** Everything the passkey signature approves, laid out to read top to bottom before signing. */

import { Card } from "@langwatch/design-system/card";
import { InlineCode } from "@langwatch/design-system/inline-code";
import { Box, Grid, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import { leaseLengthText, type StaffAccessApprovalView } from "@langwatch/staff-access-contract";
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

/** What the Organization line says for a request that names none. */
function noOrganizationLine(
  view: Pick<
    StaffAccessApprovalView,
    "subjects" | "bannedDomains" | "plusAddressDomains" | "leaseMinutes" | "featureFlagRule"
  >,
) {
  if (view.featureFlagRule !== null) {
    return "None directly. The flag rule names its organizations below.";
  }
  if (view.subjects.length > 0) return "None directly. See what the suspension changes below.";
  if (view.leaseMinutes !== null) {
    return "None directly. The lease reaches new accounts across the installation.";
  }
  if (view.bannedDomains.length > 0) {
    return "None. A ban refuses new sign-ups across the installation.";
  }
  if (view.plusAddressDomains.length > 0) {
    return "None. Plus-address domains apply to new sign-ups across the installation.";
  }
  return "None. This request reaches no organization.";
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
    | "bannedDomains"
    | "plusAddressDomains"
    | "plusAddressChange"
    | "leaseMinutes"
    | "featureFlagRule"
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
            <Text color="fg.muted">{noOrganizationLine(view)}</Text>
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
        {view.bannedDomains.length > 0 && (
          <Fact label={`Domains to ban (${view.bannedDomains.length})`}>
            <VStack align="stretch" gap={1}>
              <HStack gap={2} wrap="wrap">
                {view.bannedDomains.map((domain) => (
                  <InlineCode
                    key={domain}
                    variant="neutral"
                    data-testid="staff-access-banned-domain"
                  >
                    {domain}
                  </InlineCode>
                ))}
              </HStack>
              <Text
                textStyle="bodySm"
                color="fg.muted"
                data-testid="staff-access-banned-domains-limit"
              >
                The agent can ban these once, then the approval ends. It cannot ban any other domain
                with this approval, and cannot unban.
              </Text>
            </VStack>
          </Fact>
        )}
        {view.featureFlagRule !== null && (
          <>
            <Fact label="Feature flag">
              <HStack gap={2} wrap="wrap">
                <InlineCode variant="neutral" data-testid="staff-access-feature-flag-key">
                  {view.featureFlagRule.flagKey}
                </InlineCode>
                <Text fontWeight="semibold" data-testid="staff-access-feature-flag-value">
                  {view.featureFlagRule.enabled ? "On" : "Off"}
                </Text>
              </HStack>
            </Fact>
            <Fact label={`Organizations (${view.featureFlagRule.organizations.length})`}>
              <VStack align="stretch" gap={1}>
                {view.featureFlagRule.organizations.map((organization) => (
                  <HStack key={organization.id} gap={2} wrap="wrap">
                    <Text
                      fontWeight="semibold"
                      data-testid="staff-access-feature-flag-organization"
                    >
                      {organization.name ?? "No longer exists"}
                    </Text>
                    <InlineCode variant="neutral">{organization.id}</InlineCode>
                  </HStack>
                ))}
                <Text textStyle="bodySm" color="fg.muted">
                  The agent can write this rule once, then the approval ends. It cannot name another
                  flag, value or organization with this approval.
                </Text>
              </VStack>
            </Fact>
          </>
        )}
        {view.plusAddressDomains.length > 0 && (
          <Fact
            label={`${view.plusAddressChange === "remove" ? "Domains to stop allowing" : "Domains to allow"} (${view.plusAddressDomains.length})`}
          >
            <VStack align="stretch" gap={1}>
              <HStack gap={2} wrap="wrap">
                {view.plusAddressDomains.map((domain) => (
                  <InlineCode
                    key={domain}
                    variant="neutral"
                    data-testid="staff-access-plus-address-domain"
                  >
                    {domain}
                  </InlineCode>
                ))}
              </HStack>
              <Text
                textStyle="bodySm"
                color="fg.muted"
                data-testid="staff-access-plus-address-domains-limit"
              >
                The agent can make this change once, then the approval ends. It cannot change any
                other domain with this approval.
              </Text>
            </VStack>
          </Fact>
        )}
        {view.leaseMinutes !== null && (
          <Fact label="Lease">
            <Text fontWeight="semibold" data-testid="staff-access-lease-length">
              {leaseLengthText(view.leaseMinutes)}, from when the agent starts it
            </Text>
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
