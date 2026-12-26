import { Checkbox } from "@langwatch/design-system/checkbox";
import { NoDataInfoBlock } from "@langwatch/design-system/no-data-info-block";
import {
  Badge,
  Box,
  Button,
  HStack,
  Separator,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { SkeletonRows } from "@langwatch/design-system/skeletons";
import type { GuardrailAttachment } from "@langwatch/gateway-contract";
import { Plus } from "lucide-react";
import { type ReactNode, useState } from "react";

import { api } from "../../../../behavior/gateway-api.ts";
import { useGatewayHost } from "../../../../model/gateway-host.ts";
import { useSwitchGuardrails } from "../../behavior/use-switch-guardrails.ts";
import { attachedGuardrailIds } from "../../model/guardrail-choices.ts";

type GuardrailDirectionEnum = "PRE" | "POST" | "STREAM_CHUNK";

const DIRECTION_ORDER: GuardrailDirectionEnum[] = ["PRE", "POST", "STREAM_CHUNK"];

const DIRECTION_META: Record<GuardrailDirectionEnum, { label: string; hint: string }> = {
  PRE: {
    label: "Pre-request",
    hint: "Runs on the inbound prompt before it reaches the provider.",
  },
  POST: {
    label: "Post-response",
    hint: "Runs on the full completion before it returns to the caller.",
  },
  STREAM_CHUNK: {
    label: "Stream chunk",
    hint: "Runs on each streamed chunk as it passes through.",
  },
};

/**
 * VK opt-in editor for project guardrails, grouped by attachment direction.
 * Spec: specs/ai-gateway/governance/guardrails-project-scope.feature — @vk-attach scenarios.
 */
export function GuardrailAttachmentsSection({
  organizationId,
  vkId,
  projectId,
  projectSlug,
  attachments,
  revision,
  canAttach,
  onSaved,
}: {
  organizationId: string;
  vkId: string;
  projectId: string | null;
  projectSlug: string | null;
  attachments: GuardrailAttachment[];
  /** The key's revision that `attachments` were read at. */
  revision: string;
  canAttach: boolean;
  onSaved: () => void;
}) {
  const host = useGatewayHost();
  const serverAttachedIds = attachedGuardrailIds(attachments);
  const [checked, setChecked] = useState<Set<string>>(serverAttachedIds);

  const [checkedAt, setCheckedAt] = useState(revision);
  if (checkedAt !== revision) {
    setCheckedAt(revision);
    setChecked(serverAttachedIds);
  }

  const guardrailsQuery = api.gatewayGuardrails.list.useQuery(
    { projectId: projectId ?? "" },
    { enabled: !!projectId },
  );

  const { save, isSaving } = useSwitchGuardrails({
    organizationId,
    virtualKeyId: vkId,
    projectId: projectId ?? "",
    onSaved,
  });

  if (!projectId) {
    return (
      <SectionShell>
        <Text fontSize="sm" color="fg.muted">
          Guardrails are project-scoped. Scope this key to a single project to attach the project's
          guardrails.
        </Text>
      </SectionShell>
    );
  }

  const addAction = canAttach && <AddGuardrailButton vkId={vkId} projectId={projectId} />;

  if (guardrailsQuery.isLoading) {
    return (
      <SectionShell action={addAction}>
        <SkeletonRows rows={3} />
      </SectionShell>
    );
  }

  const rows = guardrailsQuery.data ?? [];
  if (rows.length === 0) {
    return (
      <SectionShell action={addAction}>
        <NoDataInfoBlock
          size="line"
          title={
            projectSlug
              ? "No guardrails defined in this project yet."
              : "No guardrails defined in this project yet. Create one from the Guardrails admin page to attach it here."
          }
          next={
            projectSlug
              ? [
                  {
                    kind: "setting",
                    label: "Create one to attach it here",
                    href: "/gateway/guardrails",
                    onNavigate: ({ href }) => host.navigate(href),
                  },
                ]
              : void 0
          }
        />
      </SectionShell>
    );
  }

  const byDirection = DIRECTION_ORDER.map((dir) => ({
    dir,
    meta: DIRECTION_META[dir],
    rows: rows.filter((r) => r.direction === dir),
  })).filter((g) => g.rows.length > 0);

  const dirty =
    checked.size !== serverAttachedIds.size ||
    [...checked].some((id) => !serverAttachedIds.has(id));

  const toggle = (id: string) => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const switched = new Map(
    rows
      .filter(({ id }) => checked.has(id) !== serverAttachedIds.has(id))
      .map(({ id }) => [id, checked.has(id)]),
  );

  return (
    <SectionShell action={addAction}>
      <VStack align="stretch" gap={4}>
        {byDirection.map(({ dir, meta, rows: dirRows }) => (
          <Box key={dir}>
            <HStack gap={2} mb={1}>
              <Text fontSize="xs" fontWeight="semibold" color="fg.muted">
                {meta.label}
              </Text>
              <Text fontSize="xs" color="fg.subtle">
                {meta.hint}
              </Text>
            </HStack>
            <VStack align="stretch" gap={1.5}>
              {dirRows.map((row) => (
                <Checkbox
                  key={row.id}
                  data-testid="gateway-guardrail-attach"
                  checked={checked.has(row.id)}
                  disabled={!canAttach}
                  onCheckedChange={() => toggle(row.id)}
                >
                  <HStack gap={2}>
                    <Text fontSize="sm">{row.name}</Text>
                    {row.evaluatorLabel && (
                      <Badge size="sm" variant="outline">
                        {row.evaluatorLabel}
                      </Badge>
                    )}
                    {row.failureMode === "FAIL_CLOSED" ? (
                      <Badge size="sm" colorPalette="red" variant="subtle">
                        fail closed
                      </Badge>
                    ) : (
                      <Badge size="sm" colorPalette="gray" variant="subtle">
                        fail open
                      </Badge>
                    )}
                  </HStack>
                </Checkbox>
              ))}
            </VStack>
          </Box>
        ))}
        {!canAttach && (
          <Text fontSize="xs" color="fg.subtle">
            You need the gatewayGuardrails:attach permission in this project to change attachments.
          </Text>
        )}
        <HStack justifyContent="flex-end">
          <Button
            size="sm"
            colorPalette="orange"
            data-testid="gateway-guardrail-attach-save"
            disabled={!canAttach || !dirty}
            loading={isSaving}
            onClick={() => void save({ seen: { attachments, revision }, switched })}
          >
            Save guardrails
          </Button>
        </HStack>
      </VStack>
    </SectionShell>
  );
}

/** Opens the guardrail drawer for this key; what it creates is on for the key at once. */
function AddGuardrailButton({ vkId, projectId }: { vkId: string; projectId: string }) {
  const host = useGatewayHost();
  if (!host.guardrailsNameEvaluators()) return null;
  if (!host.hasPermission("gatewayGuardrails:manage")) return null;
  return (
    <Button
      size="xs"
      variant="outline"
      data-testid="gateway-guardrail-add"
      onClick={() =>
        host.openDrawer({
          drawer: "gatewayGuardrail",
          params: { virtualKeyId: vkId, projectId },
        })
      }
    >
      <Plus size={12} /> Add guardrail
    </Button>
  );
}

function SectionShell({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <Box>
      <HStack justifyContent="space-between" mb={2}>
        <Text fontSize="sm" fontWeight="semibold">
          Guardrails
        </Text>
        {action}
      </HStack>
      <Separator mb={3} />
      {children}
    </Box>
  );
}
