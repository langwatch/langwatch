import { PERSONAL_PROJECTS_VIEWER_LABEL } from "@langwatch/authorization";

/** What every page of a closed personal project says in place of the page (ADR-272). */
export const PERSONAL_PROJECT_PRIVATE_TITLE = "This project is private";

/** Who can see inside, for a reader who can not. */
export function personalProjectPrivateDescription({
  isOpenToViewers,
}: {
  /** The organization has people who may look inside; the reader is not one of them. */
  isOpenToViewers: boolean;
}): string {
  return isOpenToViewers
    ? `Only its owner and people your organization gave the ${PERSONAL_PROJECTS_VIEWER_LABEL} permission can see what's inside.`
    : "Only its owner can see what's inside.";
}
