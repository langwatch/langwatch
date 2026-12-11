/**
 * Asked before a board that reads my own coding agents is shared: nobody else can read them, so
 * the others would see its layout with no data (ADR-003, Consequences).
 * @see modules/dashboard/specs/dashboards-v4.feature
 */

import { Banner } from "@langwatch/design-system/banner";
import { Dialog } from "@langwatch/design-system/dialog";
import { Button, HStack, Text, VStack } from "@langwatch/design-system/primitives";

export function ShareDataWarningDialog({
  audience,
  onCancel,
  onChangeData,
  onShareAnyway,
}: {
  /** Who the board would be shared with, such as the organization's name; absent while closed. */
  audience: string | undefined;
  onCancel: () => void;
  onChangeData: () => void;
  onShareAnyway: () => void;
}) {
  return (
    <Dialog
      open={audience !== void 0}
      size="sm"
      role="alertdialog"
      initialFocus="cancel"
      onClose={onCancel}
      title={`Share with everyone in ${audience ?? ""}?`}
      showCloseButton={false}
      footerContent={
        <HStack justify="flex-end" gap={2} width="full">
          <Button size="sm" variant="ghost" data-frame-action="cancel" onClick={onCancel}>
            Cancel
          </Button>
          <Button size="sm" variant="outline" data-frame-action="secondary" onClick={onChangeData}>
            Change data
          </Button>
          <Button size="sm" colorPalette="teal" data-frame-action="primary" onClick={onShareAnyway}>
            Share anyway
          </Button>
        </HStack>
      }
    >
      <VStack align="stretch" gap={3}>
        <Text textStyle="bodySm">
          The charts read{" "}
          <Text as="span" fontWeight="semibold">
            your coding agents
          </Text>
          . Only you can read them.
        </Text>
        <Banner status="warning">
          Other members see the layout with no data. Pick data they can read to show them the
          charts.
        </Banner>
      </VStack>
    </Dialog>
  );
}
