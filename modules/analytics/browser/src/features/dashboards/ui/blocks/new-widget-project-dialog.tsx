/**
 * Asked before the editor opens on a new widget where its address was opened or reloaded with no
 * project picked, on a dashboard with no product or whose saved data the person can't use: nothing
 * previews or saves until one is.
 * @see modules/dashboard/specs/dashboards-where-you-make-them.feature
 */

import { Dialog } from "@langwatch/design-system/dialog";
import { Button, HStack } from "@langwatch/design-system/primitives";
import { useState } from "react";

import type { ProjectPick } from "../../behavior/use-new-widget-project.ts";
import { ProjectPickField } from "./project-pick-field.tsx";

export function NewWidgetProjectDialog({
  pick,
  onClose,
}: {
  pick: ProjectPick;
  onClose: () => void;
}) {
  // Held here until Continue: arrowing through the list must not open the editor on the first.
  const [chosenId, setChosenId] = useState<string | undefined>();
  const openEditor = () => {
    if (chosenId !== void 0) pick.onPick(chosenId);
  };
  return (
    <Dialog
      open
      size="sm"
      onClose={onClose}
      title="New widget"
      showCloseButton={false}
      onSubmit={openEditor}
      footerContent={
        <HStack justify="flex-end" gap={2} width="full">
          <Button size="sm" variant="ghost" data-frame-action="cancel" onClick={onClose}>
            Cancel
          </Button>
          <Button size="sm" type="submit" colorPalette="teal" disabled={chosenId === void 0}>
            Continue
          </Button>
        </HStack>
      }
    >
      <ProjectPickField pick={{ ...pick, pickedId: chosenId, onPick: setChosenId }} />
    </Dialog>
  );
}
