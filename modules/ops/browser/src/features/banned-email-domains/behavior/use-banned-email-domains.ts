/**
 * The page's read and its two writes, through organization's `bannedEmailDomains.*` (ADR-218).
 * A confirmed write cancels a running read first, so an older list cannot overwrite the answer.
 */
import { api } from "../../../behavior/ops-api.ts";
import { useShowErrorToast } from "../../../behavior/ops-feedback.ts";

export function useBannedEmailDomains({
  onBanned,
  onUnbanned,
}: {
  onBanned: () => void;
  onUnbanned: () => void;
}) {
  const utils = api.useUtils();
  const showErrorToast = useShowErrorToast();
  const list = api.bannedEmailDomains.find.useQuery();
  const ban = api.bannedEmailDomains.ban.useMutation({
    onSuccess: async (rows) => {
      onBanned();
      await utils.bannedEmailDomains.find.cancel();
      const added = new Set(rows.map(({ domain }) => domain));
      utils.bannedEmailDomains.find.setData(undefined, (old) =>
        old ? [...rows, ...old.filter(({ domain }) => !added.has(domain))] : old,
      );
    },
  });
  const unban = api.bannedEmailDomains.unban.useMutation({
    onSuccess: async (_answer, { domain }) => {
      onUnbanned();
      await utils.bannedEmailDomains.find.cancel();
      utils.bannedEmailDomains.find.setData(undefined, (old) =>
        old?.filter((row) => row.domain !== domain),
      );
    },
    onError: (error: unknown) =>
      showErrorToast({ error, fallbackTitle: "Couldn't unban the domain" }),
  });
  return { list, ban, unban };
}
