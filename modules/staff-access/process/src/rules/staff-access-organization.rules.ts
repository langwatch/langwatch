/**
 * Which organization a request's slug or name points at. An id resolves before this; a slug or
 * name that several organizations answer to is refused with the candidates, never picked.
 * Spec: modules/staff-access/specs/staff-access-functions-providers.feature
 */
import {
  StaffAccessNotFoundError,
  StaffAccessOrganizationAmbiguousError,
} from "@langwatch/staff-access-contract";

type Named = Readonly<{ id: string; slug: string; name: string }>;

/**
 * The one organization whose slug is `query`, or whose name is `query` ignoring case.
 * @throws {StaffAccessNotFoundError} when none answers to it
 * @throws {StaffAccessOrganizationAmbiguousError} when more than one does
 */
export function organizationNamed<Summary extends Named>({
  query,
  summaries,
}: {
  query: string;
  summaries: readonly Summary[];
}): Summary {
  const wanted = query.trim().toLowerCase();
  const candidates = summaries.filter(
    (summary) => summary.slug === query || summary.name.trim().toLowerCase() === wanted,
  );
  const [only, ...others] = candidates;
  if (!only) throw new StaffAccessNotFoundError();
  if (others.length > 0) throw new StaffAccessOrganizationAmbiguousError({ candidates });
  return only;
}
