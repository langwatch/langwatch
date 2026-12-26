/** What `boards.resolve` answers of a board that decides which project it reads. */
export type BoardProjectReading = {
  /** Null for a board that belongs to no product, which reads no project in view. */
  homeProduct: string | null;
  scope: string;
  /** The project that stores it, named only where the reader may read it. */
  project?:
    | { isOwnPersonal?: true | undefined; isOthersPersonal?: true | undefined }
    | null
    | undefined;
};

/**
 * Whether an Organization board at `/dashboards/<id>` reads the project in view (ADR-003, R12).
 * A Coding agents board keeps reading the shared project that stores it, if the reader may; at a
 * project's own address it reads that project. An unnamed one may be a colleague's personal one.
 */
export function followsProjectInView({
  homeProduct,
  scope,
  project,
}: BoardProjectReading): boolean {
  if (scope !== "ORGANIZATION" || project?.isOwnPersonal) return false;
  if (homeProduct === "llm-ops") return true;
  return homeProduct === "me" && (!project || project.isOthersPersonal === true);
}
