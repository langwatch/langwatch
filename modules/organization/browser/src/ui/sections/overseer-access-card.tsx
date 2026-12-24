/**
 * Overseer access as an organization's admins see it under the people: what it is and a way to
 * ask, who asked and when, or that it is on. Draws nothing for anybody else.
 * Spec: modules/organization/specs/overseer-access-request.feature
 */
import { Link } from "@langwatch/browser-host/link";
import { Card } from "@langwatch/design-system/card";
import {
  Box,
  Button,
  Field,
  HStack,
  Input,
  Skeleton,
  Stack,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import {
  OVERSEER_ACCESS_REASON_MAX_LENGTH,
  type OverseerAccessStatus,
} from "@langwatch/organization-contract";
import { readableDate } from "@langwatch/time";
import { Eye } from "lucide-react";
import { type FormEvent, type ReactNode, useRef, useState } from "react";

import { useOverseerAccess } from "../../behavior/use-overseer-access.ts";
import { useOrganizationHost } from "../../model/organization-host.ts";

export function OverseerAccessCard() {
  const host = useOrganizationHost();
  const { organizationId } = host.scope();
  if (!organizationId || !host.hasOrganizationPermission("organization:manage")) return null;

  // Keyed, so a reason half written for one organization never follows to the next.
  return <AdminCard key={organizationId} organizationId={organizationId} />;
}

function AdminCard({ organizationId }: { organizationId: string }) {
  const overseer = useOverseerAccess({ organizationId });
  const body = useRef<HTMLDivElement>(null);

  const send = async (reason: string) => {
    // The form leaves with its focus; the card takes it, so a keyboard reader keeps their place.
    if (await overseer.send({ reason })) body.current?.focus();
  };

  return (
    <Card
      title="Overseer access"
      titleLevel={3}
      icon={<Eye size={16} aria-hidden />}
      data-testid="overseer-access-card"
    >
      <Box ref={body} tabIndex={-1} aria-live="polite">
        {overseer.isFailed ? (
          <TryAgain onRetry={overseer.retry} isRetrying={overseer.isRetrying}>
            Couldn&apos;t load whether overseer access is on.
          </TryAgain>
        ) : (
          <Standing
            access={overseer.access}
            isSending={overseer.isSending}
            onSend={(reason) => void send(reason)}
          />
        )}
      </Box>
    </Card>
  );
}

function Standing({
  access,
  isSending,
  onSend,
}: {
  access: OverseerAccessStatus | undefined;
  isSending: boolean;
  onSend: (reason: string) => void;
}) {
  if (!access) return <Skeleton height="20px" maxWidth="420px" />;
  if (access.status === "on") {
    return (
      <Text fontSize="sm" color="fg.muted">
        Overseer access is on for your organization&apos;s admins. Looks are recorded in the{" "}
        <Link href="/settings/audit-log" fontSize="sm">
          audit log
        </Link>
        .
      </Text>
    );
  }
  if (access.status === "requested") {
    const by = access.requestedBy ? ` by ${access.requestedBy}` : "";
    const requested = `Requested${by} on ${formatDay(access.requestedAt)}.`;
    if (!access.isStaffTold && !access.hasStaffChannel) {
      return (
        <Text fontSize="sm" color="fg.muted" maxWidth="72ch">
          {requested} Your request is saved. Ask whoever runs your LangWatch installation to turn on
          overseer access.
        </Text>
      );
    }
    if (!access.isStaffTold) {
      // The stored request keeps its reason, so sending it again asks for none.
      return (
        <TryAgain onRetry={() => onSend("")} isRetrying={isSending}>
          {requested} We couldn&apos;t reach our team.
        </TryAgain>
      );
    }
    return (
      <Text fontSize="sm" color="fg.muted">
        {requested} We&apos;ll get back to you.
      </Text>
    );
  }
  return <AskForAccess isSending={isSending} onSend={onSend} />;
}

function AskForAccess({
  isSending,
  onSend,
}: {
  isSending: boolean;
  onSend: (reason: string) => void;
}) {
  const [reason, setReason] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!isSending) onSend(reason);
  };

  return (
    <form onSubmit={submit}>
      <VStack align="stretch" gap={3}>
        <Text fontSize="sm" color="fg.muted" maxWidth="72ch">
          Personal projects are private to their owner. With overseer access, your
          organization&apos;s admins can look inside. Looks are recorded in the audit log.
        </Text>
        <Stack
          direction={{ base: "column", md: "row" }}
          align={{ base: "stretch", md: "flex-end" }}
          gap={2}
        >
          <Field.Root maxWidth={{ md: "420px" }}>
            <Field.Label>Reason (optional)</Field.Label>
            <Input
              size="sm"
              value={reason}
              maxLength={OVERSEER_ACCESS_REASON_MAX_LENGTH}
              onChange={(event) => setReason(event.target.value)}
            />
          </Field.Root>
          <Button type="submit" size="sm" variant="outline" flexShrink={0} loading={isSending}>
            Request overseer access
          </Button>
        </Stack>
      </VStack>
    </form>
  );
}

function TryAgain({
  children,
  onRetry,
  isRetrying,
}: {
  children: ReactNode;
  onRetry: () => void;
  isRetrying: boolean;
}) {
  return (
    <HStack gap={3} flexWrap="wrap">
      <Text fontSize="sm" color="fg.muted">
        {children}
      </Text>
      <Button size="xs" variant="outline" loading={isRetrying} onClick={onRetry}>
        Try again
      </Button>
    </HStack>
  );
}

/** Spelled out, never abbreviated: "24 Aug 2026", not "24/08". */
function formatDay(at: number): string {
  return readableDate(at).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}
