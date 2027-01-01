import type { WireOf } from "@langwatch/api/web";
import { Menu } from "@langwatch/design-system/menu";
import type { Evaluator } from "@langwatch/evaluator-contract";
import { ArrowUp, Clock, Code, Copy, MoreVertical, RefreshCw } from "lucide-react";
import type { MouseEvent } from "react";
import { LuPencil, LuTrash2 } from "react-icons/lu";

export type EvaluatorCardActions = {
  onEdit?: () => void;
  onDelete?: () => void;
  onUseFromApi?: () => void;
  onReplicate?: () => void;
  onPushToCopies?: () => void;
  onSyncFromSource?: () => void;
  onViewHistory?: () => void;
};

/** What can be done with an evaluator from its card. */
export function EvaluatorCardMenu({
  evaluator,
  onEdit,
  onDelete,
  onUseFromApi,
  onReplicate,
  onPushToCopies,
  onSyncFromSource,
  onViewHistory,
}: EvaluatorCardActions & { evaluator: WireOf<Evaluator> }) {
  const isCopiedEvaluator = Boolean(evaluator.copiedFromEvaluatorId);
  const hasCopies = (evaluator.copyCount ?? evaluator._count?.copiedEvaluators ?? 0) > 0;
  const stop = (callback: () => void) => (event: MouseEvent) => {
    event.stopPropagation();
    callback();
  };

  return (
    <Menu.Root>
      <Menu.Trigger
        // The trigger draws only an icon, so its name says which card it belongs to.
        aria-label={`Actions for ${evaluator.name}`}
      >
        <MoreVertical size={16} />
      </Menu.Trigger>
      <Menu.Content>
        {onEdit && (
          <Menu.Item value="edit" onClick={stop(onEdit)}>
            <LuPencil size={14} /> Edit
          </Menu.Item>
        )}
        {onUseFromApi && (
          <Menu.Item
            value="use-from-api"
            onClick={stop(onUseFromApi)}
            data-testid={`evaluator-use-api-${evaluator.id}`}
          >
            <Code size={14} /> Use via API
          </Menu.Item>
        )}
        {isCopiedEvaluator && onSyncFromSource && (
          <Menu.Item value="sync" onClick={stop(onSyncFromSource)}>
            <RefreshCw size={16} /> Update from source
          </Menu.Item>
        )}
        {hasCopies && onPushToCopies && (
          <Menu.Item value="push" onClick={stop(onPushToCopies)}>
            <ArrowUp size={16} /> Push to replicas
          </Menu.Item>
        )}
        {onReplicate && (
          <Menu.Item value="replicate" onClick={stop(onReplicate)}>
            <Copy size={16} /> Replicate to another project
          </Menu.Item>
        )}
        {onViewHistory && (
          <Menu.Item value="history" onClick={stop(onViewHistory)}>
            <Clock size={14} /> View history
          </Menu.Item>
        )}
        {onDelete && (
          <Menu.Item value="delete" color="red.fg" onClick={stop(onDelete)}>
            <LuTrash2 size={14} /> Delete
          </Menu.Item>
        )}
      </Menu.Content>
    </Menu.Root>
  );
}
