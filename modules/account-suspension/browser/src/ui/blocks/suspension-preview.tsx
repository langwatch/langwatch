/** What suspending this person changes, and the shared organizations it leaves to a human. */

import type { AccountSuspensionPreview } from "@langwatch/account-suspension-contract";
import { Banner } from "@langwatch/design-system/banner";
import { InlineCode } from "@langwatch/design-system/inline-code";
import { Box, HStack, Text, VStack } from "@langwatch/design-system/primitives";

import { paidSeatWarning } from "../../model/suspension-copy.ts";

function projects(count: number): string {
  return count === 1 ? "1 project" : `${count} projects`;
}

export function SuspensionPreview({ preview }: { preview: AccountSuspensionPreview }) {
  return (
    <VStack align="stretch" gap={4} data-testid="suspension-preview">
      <HStack gap={2} wrap="wrap">
        <Text fontWeight="semibold" data-testid="suspension-preview-email">
          {preview.userEmail ?? "No email on record"}
        </Text>
        {preview.userName && <Text color="fg.muted">{preview.userName}</Text>}
        <InlineCode variant="neutral">{preview.userId}</InlineCode>
      </HStack>
      {preview.paidSeatOrganizations.length > 0 && (
        <PaidSeatBanner organizations={preview.paidSeatOrganizations} />
      )}
      {preview.openSuspension && (
        <Banner status="info" placement="inline" title="Already suspended">
          Suspending again finishes any step the last run could not.
        </Banner>
      )}
      <VStack align="stretch" gap={1}>
        <Text textStyle="label">Switched off: organizations only this person belongs to</Text>
        {preview.ownOrganizations.length === 0 ? (
          <Text textStyle="bodySm" color="fg.muted">
            None. Only the account, its sessions and its own keys are switched off.
          </Text>
        ) : (
          <Box as="ul" listStyleType="none" data-testid="suspension-preview-own">
            {preview.ownOrganizations.map((org) => (
              <HStack as="li" key={org.organizationId} gap={2} paddingY={0.5}>
                <Text fontWeight="semibold">{org.organizationName}</Text>
                <Text textStyle="bodySm" color="fg.muted">
                  {projects(org.projects)}
                </Text>
              </HStack>
            ))}
          </Box>
        )}
      </VStack>
      {preview.sharedOrganizations.length > 0 && (
        <VStack align="stretch" gap={1} data-testid="suspension-preview-shared">
          <Text textStyle="label">
            Shared with someone else: only this person's own gateway keys are revoked, the rest
            needs a human
          </Text>
          <Box as="ul" listStyleType="none">
            {preview.sharedOrganizations.map((org) => (
              <VStack as="li" key={org.organizationId} align="start" gap={0} paddingY={0.5}>
                <HStack gap={2} wrap="wrap">
                  <Text fontWeight="semibold">{org.organizationName}</Text>
                  <Text textStyle="bodySm" color="fg.muted">
                    {`${org.otherActiveMembers} other active ${org.otherActiveMembers === 1 ? "member" : "members"}`}
                  </Text>
                </HStack>
                {org.otherMembers.length > 0 && (
                  <Text textStyle="xs" color="fg.muted">
                    {org.otherMembers.map((member) => member.email ?? member.userId).join(", ")}
                  </Text>
                )}
              </VStack>
            ))}
          </Box>
        </VStack>
      )}
    </VStack>
  );
}

function PaidSeatBanner({
  organizations,
}: {
  organizations: AccountSuspensionPreview["paidSeatOrganizations"];
}) {
  const { title, body } = paidSeatWarning({ organizations });
  return (
    <Banner
      status="warning"
      placement="inline"
      title={title}
      data-testid="suspension-preview-paid-seat"
    >
      {body}
    </Banner>
  );
}
