/** The page's read and its two writes, through organization's `bannedEmailDomains.*` (ADR-210). */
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
    onSuccess: async () => {
      onBanned();
      await utils.bannedEmailDomains.find.invalidate();
    },
  });
  const unban = api.bannedEmailDomains.unban.useMutation({
    onSuccess: async () => {
      onUnbanned();
      await utils.bannedEmailDomains.find.invalidate();
    },
    onError: (error: unknown) =>
      showErrorToast({ error, fallbackTitle: "Couldn't unban the domain" }),
  });
  return { list, ban, unban };
}
