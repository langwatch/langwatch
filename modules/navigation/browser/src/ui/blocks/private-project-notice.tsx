import { AccessState } from "@langwatch/design-system/access-state";
import { Button, Center } from "@langwatch/design-system/primitives";
import {
  PERSONAL_PROJECT_PRIVATE_DESCRIPTION,
  PERSONAL_PROJECT_PRIVATE_TITLE,
} from "@langwatch/project-contract";

/** In place of every page of somebody else's personal project that is closed to the reader. */
export function PrivateProjectNotice({ onLeave }: { onLeave: () => void }) {
  return (
    <Center minHeight="50vh" width="full" padding={{ base: 4, md: 8 }}>
      <AccessState
        kind="permission"
        title={PERSONAL_PROJECT_PRIVATE_TITLE}
        description={PERSONAL_PROJECT_PRIVATE_DESCRIPTION}
        actions={
          <Button size="sm" colorPalette="orange" onClick={onLeave}>
            Back to home
          </Button>
        }
        data-testid="private-project-notice"
      />
    </Center>
  );
}
