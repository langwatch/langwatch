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
import { Plus } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";

import { api } from "../../../../behavior/gateway-api.ts";
import { useGatewayToaster, useShowErrorToast } from "../../../../behavior/gateway-feedback.ts";
import { useGatewayHost } from "../../../../model/gateway-host.ts";

type GuardrailDirectionEnum = "PRE" | "POST" | "STREAM_CHUNK";
type WireDirection = "pre" | "post" | "stream_chunk";

type GuardrailAttachment = { direction: WireDirection; guardrailIds: string[] };

const DIRECTION_ORDER: GuardrailDirectionEnum[] = ["PRE", "POST", "STREAM_CHUNK"];

const DIRECTION_META: Record<
  GuardrailDirectionEnum,
  { wire: WireDirection; label: string; hint: string }
> = {
  PRE: {
    wire: "pre",
    label: "Pre-request",
    hint: "Runs on the inbound prompt before it reaches the provider.",
  },
  POST: {
    wire: "post",
    label: "Post-response",
    hint: "Runs on the full completion before it returns to the caller.",
  },
  STREAM_CHUNK: {
    wire: "stream_chunk",
    label: "Stream chunk",
    hint: "Runs on each streamed chunk as it passes through.",
  },
};

function flattenAttachedIds(attachments: GuardrailAttachment[]): Set<string> {
  const set = new Set<string>();
  for (const a of attachments) {
    for (const id of a.guardrailIds) set.add(id);
  }
  return set;
}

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
  canAttach,
  onSaved,
}: {
  organizationId: string;
  vkId: string;
  projectId: string | null;
  projectSlug: string | null;
  attachments: GuardrailAttachment[];
  canAttach: boolean;
  onSaved: () => void;
}) {
  const toaster = useGatewayToaster();
  const showErrorToast = useShowErrorToast();
  const host = useGatewayHost();
  const serverAttachedIds = useMemo(() => flattenAttachedIds(attachments), [attachments]);
  const [checked, setChecked] = useState<Set<string>>(serverAttachedIds);

  const [attachedFrom, setAttachedFrom] = useState(serverAttachedIds);
  if (attachedFrom !== serverAttachedIds) {
    setAttachedFrom(serverAttachedIds);
    setChecked(new Set(serverAttachedIds));
  }

  const guardrailsQuery = api.gatewayGuardrails.list.useQuery(
    { projectId: projectId ?? "" },
    { enabled: !!projectId },
  );

  const updateMutation = api.virtualKeys.update.useMutation({
    onSuccess: () => {
      toaster.create({ title: "Guardrails updated", type: "success" });
      onSaved();
    },
    onError: (err) => {
      // The permission denial is a handled `guardrail_attach_forbidden` now,
      // so its copy lives in the registry with everything else — no branching
      // on message prose, which the boundary is explicitly free to change.
      showErrorToast({
        error: err,
        fallbackTitle: "Couldn't update the guardrails",
      });
    },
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

  const save = () => {
    // Regroup checked guardrails by their own direction into wire tuples.
    const grouped = new Map<WireDirection, string[]>();
    for (const row of rows) {
      if (!checked.has(row.id)) continue;
      const wire = DIRECTION_META[row.direction as GuardrailDirectionEnum].wire;
      const list = grouped.get(wire) ?? [];
      list.push(row.id);
      grouped.set(wire, list);
    }
    const guardrailAttachments: GuardrailAttachment[] = [...grouped.entries()]
      .map(([direction, guardrailIds]) => ({ direction, guardrailIds }))
      .filter((a) => a.guardrailIds.length > 0);

    updateMutation.mutate({
      organizationId,
      id: vkId,
      config: { guardrailAttachments },
    });
  };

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
            loading={updateMutation.isPending}
            onClick={save}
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
