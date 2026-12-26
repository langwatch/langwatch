/**
 * Who looked inside the reader's own personal project.
 * Spec: specs/ai-gateway/governance/personal-project-readers.feature
 */
import { Card } from "@langwatch/design-system/card";
import { FormattedDate } from "@langwatch/design-system/formatted-date";
import { Alert, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import { SkeletonRows } from "@langwatch/design-system/skeletons";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";

import { api, type PersonalProjectLook } from "../../behavior/personal-workspace-api.ts";

type OwnersProject = { organizationId: string; projectId: string };

export function PersonalProjectLooksCard({ organizationId, projectId }: OwnersProject) {
  const looks = api.organization.getPersonalProjectLooks.useQuery(
    { organizationId, projectId },
    { retry: false, refetchOnWindowFocus: false },
  );
  // Whose the project is may not be clear on record: then there is no owner to show a list to.
  if (readHandledError(looks.error)?.code === "permission_denied") return null;
  return (
    <Card
      title="Who looked in your project"
      description="Only you can see what's inside, unless your organization has overseer access. Each look by an overseer is listed here, up to the newest 50 of the last 90 days."
    >
      <Looks looks={looks.data?.looks} hasFailed={looks.isError} />
    </Card>
  );
}

function Looks({
  looks,
  hasFailed,
}: {
  looks: readonly PersonalProjectLook[] | undefined;
  hasFailed: boolean;
}) {
  if (hasFailed) {
    return (
      <Alert.Root status="error" size="sm">
        <Alert.Indicator />
        <Alert.Title>Couldn&apos;t load who looked. Reload the page to try again.</Alert.Title>
      </Alert.Root>
    );
  }
  if (!looks) return <SkeletonRows rows={2} label="Loading who looked" />;
  if (looks.length === 0) {
    return (
      <Text fontSize="sm" color="fg.muted">
        No overseer has looked.
      </Text>
    );
  }
  return (
    <VStack as="ul" align="stretch" gap={2} listStyleType="none">
      {looks.map((look, index) => (
        // Two looks can share a name and a time, and the list never reorders.
        <HStack
          as="li"
          key={`${look.lookedAt}-${index}`}
          justify="space-between"
          gap={4}
          fontSize="sm"
        >
          <Text minWidth={0} overflowWrap="anywhere">
            {whoLooked(look)}
          </Text>
          <Text color="fg.muted" flexShrink={0}>
            <FormattedDate value={look.lookedAt} display="datetime" />
          </Text>
        </HStack>
      ))}
    </VStack>
  );
}

function whoLooked({ name, withKey, byStaff }: PersonalProjectLook): string {
  if (byStaff) return name ? `LangWatch staff, acting as ${name}` : "LangWatch staff";
  if (withKey) return name ? `${name}, with a key` : "An API key";
  return name ?? "Someone with no name on record";
}
