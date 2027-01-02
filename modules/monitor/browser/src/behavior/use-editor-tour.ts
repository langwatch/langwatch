/**
 * The editor's tour: open on a member's first new evaluation until they end it, which the account
 * remembers. Langy at work in the page keeps it away without ending it for the member.
 * @see modules/monitor/specs/online-evaluation-editor-tour.feature
 */
import { useState } from "react";

import { useMonitorHost } from "../model/monitor-host.ts";
import { monitorApi } from "./monitor-api.ts";

const TOUR = "online_evaluation_editor";

export function useEditorTour({
  isNew,
  isLangyDriving,
}: {
  isNew: boolean;
  isLangyDriving: boolean;
}): Readonly<{ isOpen: boolean; close: () => void }> {
  const isLangyProposal = useMonitorHost().route().query.proposal !== undefined;
  const [isClosed, setIsClosed] = useState(false);
  const utils = monitorApi.useUtils();
  const dismissed = monitorApi.user.getDismissedTours.useQuery({}, { enabled: isNew });
  const dismiss = monitorApi.user.dismissTour.useMutation({
    onSuccess: (answer) => utils.user.getDismissedTours.setData({}, answer),
  });
  const isOwed = dismissed.data !== undefined && !dismissed.data.tours.includes(TOUR);
  return {
    isOpen: isNew && isOwed && !isClosed && !isLangyDriving && !isLangyProposal,
    close: () => {
      setIsClosed(true);
      dismiss.mutate({ tour: TOUR });
    },
  };
}
