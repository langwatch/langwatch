/** The page's read and its two writes, through organization's `bannedEmailDomains.*` (ADR-210). */
import { api } from "../../../behavior/ops-api.ts";

export function useBannedEmailDomains({ onBanned }: { onBanned: () => void }) {
  const utils = api.useUtils();
  const list = api.bannedEmailDomains.find.useQuery();
  const ban = api.bannedEmailDomains.ban.useMutation({
    onSuccess: async () => {
      onBanned();
      await utils.bannedEmailDomains.find.invalidate();
    },
  });
  const unban = api.bannedEmailDomains.unban.useMutation({
    onSuccess: async () => {
      await utils.bannedEmailDomains.find.invalidate();
    },
  });
  return { list, ban, unban };
}
