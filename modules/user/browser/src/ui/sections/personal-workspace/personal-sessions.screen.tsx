import { useRecordPageOpened } from "@langwatch/auth-client";
import { NoDataInfoBlock } from "@langwatch/design-system/no-data-info-block";
import { PageLayout } from "@langwatch/design-system/page-layout";
import { Skeleton, Text, VStack } from "@langwatch/design-system/primitives";
import { codingAgentsPath } from "@langwatch/user-contract";

import { CodingAgentSessionsTable } from "../../../behavior/lent-coding-agent-tables.tsx";
import { usePersonalRouter } from "../../../behavior/personal-workspace-router.ts";
import { usePersonalContext } from "../../../behavior/use-personal-context.ts";
import { PERSONAL_WORKSPACE_WAIT_HINT } from "../../../behavior/use-personal-workspace-wait.ts";
import { PersonalWorkspaceLayout } from "../personal-workspace-layout.tsx";

/**
 * The personal Sessions page: every coding-agent session, most recently
 * active first, and its context cost. Routing and layout only, the table owns
 * its own reads. Spec: specs/coding-agent/sessions-screen.feature.
 */
export function PersonalSessionsScreen() {
  const router = usePersonalRouter();
  useRecordPageOpened({ page: "me_sessions" });
  const {
    ready,
    isPersonalProjectResolved,
    isWorkspacePending,
    personalProjectId,
    personalProjectSlug,
  } = usePersonalContext();

  const isWorkspaceResolved = ready && isPersonalProjectResolved;

  return (
    <>
      <PageLayout.Header>
        <PageLayout.Heading>Sessions</PageLayout.Heading>
      </PageLayout.Header>
      <PersonalWorkspaceLayout>
        <VStack align="stretch" gap={6} width="full">
          <VStack align="start" gap={0}>
            <Text color="fg.muted" fontSize="sm">
              Every coding-agent session you ran, the most recently active first, with the context
              it carried, how often it compacted, how long it worked against how long it waited on
              you, and the pull requests it drove. Choosing a session replays it in the terminal.
            </Text>
          </VStack>

          {/* The workspace is resolved before anything is claimed about it, and
            that takes both flags: `ready` covers the session and the
            organization, and the project is read only once those land, so
            `ready` alone still leaves a window with no project id yet. Saying
            "no sessions" in that window states a fact that is not known to be
            true. */}
          {!isWorkspaceResolved && <Skeleton height="180px" borderRadius="md" />}
          {isWorkspacePending && (
            <Text fontSize="sm" color="fg.muted">
              {PERSONAL_WORKSPACE_WAIT_HINT}
            </Text>
          )}
          {isWorkspaceResolved && personalProjectId ? (
            <CodingAgentSessionsTable
              projectId={personalProjectId}
              projectSlug={personalProjectSlug}
            />
          ) : null}
          {isWorkspaceResolved && !personalProjectId && (
            <NoDataInfoBlock
              size="line"
              title="No sessions yet"
              next={[
                {
                  kind: "setting",
                  label: "Connect your AI tools",
                  href: codingAgentsPath({ page: "configure" }),
                  onNavigate: ({ href }) => router.push(href),
                },
              ]}
            />
          )}
        </VStack>
      </PersonalWorkspaceLayout>
    </>
  );
}

export default PersonalSessionsScreen;
