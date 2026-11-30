/**
 * `/ops/suspensions`: suspend an account in one step and lift it, each signed with the
 * operator's passkey. Spec: modules/account-suspension/specs/account-suspension.feature
 */

import type { AccountSuspensionView } from "@langwatch/account-suspension-contract";
import { Link } from "@langwatch/browser-host/link";
import { AccessState } from "@langwatch/design-system/access-state";
import { PageLayout } from "@langwatch/design-system/page-layout";
import { Button, Heading, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import { SkeletonRows } from "@langwatch/design-system/skeletons";
import { HandledErrorAlert } from "@langwatch/error-views";
import { UserX } from "lucide-react";
import { useState } from "react";

import { useSuspensions } from "../../behavior/use-suspensions.ts";
import { SuspensionsTable } from "../blocks/suspensions-table.tsx";
import { LiftSuspensionDialog } from "./lift-suspension-dialog.tsx";
import { SuspendAccountDialog } from "./suspend-account-dialog.tsx";

export default function SuspensionsScreen() {
  return (
    <>
      <PageLayout.Header>
        <PageLayout.Heading>Account suspensions</PageLayout.Heading>
      </PageLayout.Header>
      <PageLayout.Container width="fill">
        <SuspensionsContent />
      </PageLayout.Container>
    </>
  );
}

export function SuspensionsContent() {
  const suspensions = useSuspensions();
  const { overview } = suspensions;
  const [suspendOpen, setSuspendOpen] = useState(false);
  const [lifting, setLifting] = useState<AccountSuspensionView | null>(null);

  const loadFailed = overview.error ? (
    <HandledErrorAlert
      error={overview.error}
      fallbackTitle="Couldn't load suspensions"
      onRetry={() => void overview.refetch()}
    />
  ) : null;
  if (!overview.data) return loadFailed ?? <SkeletonRows rows={8} />;

  return (
    <VStack align="stretch" gap={6}>
      {loadFailed}
      <HStack justify="space-between" align="end" gap={4} wrap="wrap">
        <VStack align="start" gap={0.5}>
          <Heading as="h2" size="md">
            Suspended accounts
          </Heading>
          <Text textStyle="bodySm" color="fg.muted">
            A suspension signs the person out everywhere and switches off what only they can reach.
            Organizations shared with someone else are left for a human.
          </Text>
        </VStack>
        {overview.data.hasPasskey ? (
          <Button
            colorPalette="red"
            size="sm"
            onClick={() => setSuspendOpen(true)}
            data-testid="suspension-open-button"
          >
            <UserX />
            Suspend an account
          </Button>
        ) : null}
      </HStack>
      {!overview.data.hasPasskey && (
        <AccessState
          kind="permission"
          compact
          data-testid="suspension-passkey-required"
          title="Add a passkey before you suspend an account"
          description="Every suspension and every lift is signed with your passkey."
          actions={
            <Button asChild size="sm" colorPalette="accent">
              <Link href="/settings/security">Add a passkey</Link>
            </Button>
          }
        />
      )}
      <SuspensionsTable suspensions={overview.data.suspensions} onLift={setLifting} />
      <SuspendAccountDialog
        open={suspendOpen}
        onClose={() => setSuspendOpen(false)}
        signing={suspensions.signing}
        signDecision={suspensions.signDecision}
      />
      <LiftSuspensionDialog
        suspension={lifting}
        onClose={() => setLifting(null)}
        signing={suspensions.signing}
        signDecision={suspensions.signDecision}
      />
    </VStack>
  );
}
