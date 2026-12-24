/** What an approved suspension would switch off, and the shared organizations it leaves alone. */

import type { AccountSuspensionPreview } from "@langwatch/account-suspension-contract";
import { Banner } from "@langwatch/design-system/banner";
import { Card } from "@langwatch/design-system/card";
import { Box, HStack, Text, VStack } from "@langwatch/design-system/primitives";

function projects(count: number): string {
  return count === 1 ? "1 project" : `${count} projects`;
}

export function SuspendPreview({ preview }: { preview: AccountSuspensionPreview }) {
  return (
    <Card padding="lg" data-testid="staff-access-suspend-preview">
      <VStack align="stretch" gap={4}>
        {preview.openSuspension && (
          <Banner status="info" placement="inline" title="Already suspended">
            Approving lets the agent run the suspension again, which finishes any step that failed.
          </Banner>
        )}
        <VStack align="stretch" gap={1}>
          <Text textStyle="label">Switched off: organizations only this person belongs to</Text>
          {preview.ownOrganizations.length === 0 ? (
            <Text textStyle="bodySm" color="fg.muted">
              None. Only the account itself, its sessions and its own keys are switched off.
            </Text>
          ) : (
            <Box as="ul" listStyleType="none" data-testid="staff-access-suspend-own">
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
          <VStack align="stretch" gap={1} data-testid="staff-access-suspend-shared">
            <Text textStyle="label">
              Shared with someone else: only this person's own virtual keys are revoked, the rest
              needs a human
            </Text>
            <Box as="ul" listStyleType="none">
              {preview.sharedOrganizations.map((org) => (
                <HStack as="li" key={org.organizationId} gap={2} paddingY={0.5} wrap="wrap">
                  <Text fontWeight="semibold">{org.organizationName}</Text>
                  <Text textStyle="bodySm" color="fg.muted">
                    {`${org.otherActiveMembers} other active ${org.otherActiveMembers === 1 ? "member" : "members"}`}
                  </Text>
                </HStack>
              ))}
            </Box>
          </VStack>
        )}
      </VStack>
    </Card>
  );
}
