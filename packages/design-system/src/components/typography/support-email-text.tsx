import { Link } from "@chakra-ui/react";
import { Fragment } from "react";

const SUPPORT_EMAIL = "support@langwatch.ai";

/** The whole address only: "ops-support@langwatch.ai" is somebody else's mailbox. */
const WHOLE_SUPPORT_EMAIL = /(?<![\w.%+-])support@langwatch\.ai(?![\w-]|\.\w)/;

/** A sentence whose support address, where it names one, opens a new email. */
export function SupportEmailText({ children }: { children: string }) {
  return children.split(WHOLE_SUPPORT_EMAIL).map((text, index) => (
    <Fragment key={index}>
      {index > 0 && (
        <Link href={`mailto:${SUPPORT_EMAIL}`} color="inherit" textDecoration="underline">
          {SUPPORT_EMAIL}
        </Link>
      )}
      {text}
    </Fragment>
  ));
}
