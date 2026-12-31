/**
 * What a braid preview reads of each side of its pair, and what of it the one looking may see.
 * @see modules/trace/specs/trace-viewer-protection.feature
 */
import {
  braidConditionTermsOf,
  isSpanBraidGrant,
  narrowAuthorization,
  ownProjectIdReadBy,
  type Authorization,
  type CompiledWhere,
} from "@langwatch/authorization";
import type { Protections, SpanTreeNode } from "@langwatch/trace-contract";

import {
  refuseWithheldValues,
  restrictedAttributeMatcher,
  restrictedValueMatcher,
} from "../../../rules/trace-field-attributes.rules.ts";
import { withoutRestrictedCopies } from "../../../rules/trace-read-mappers.rules.ts";

/** One side of the pair: its project, and the proof that reads it alone. */
export type BraidSide = { projectId: string; authorization: Authorization };

/** One proof's own project, and the proof narrowed to it, never widened. */
export function ownOf(authorization: Authorization): BraidSide {
  const projectId = ownProjectIdReadBy(authorization);
  return {
    projectId,
    authorization: narrowAuthorization({ authorization, projectId }),
  };
}

/**
 * The live fence's link floor (ADR-201 §3, `heldTraceOf`): spans on either side link only from
 * the earliest window of every braid into the reader, any owner's, the draft replacing the edited.
 */
export function heldFromOf({
  reader,
  replacedBraidId,
  draftFromMs,
}: {
  reader: BraidSide;
  replacedBraidId: string | undefined;
  draftFromMs: number;
}): number {
  const froms = reader.authorization.grants
    .filter((grant) => isSpanBraidGrant(grant))
    .filter((grant) => replacedBraidId === undefined || !grant.via.includes(replacedBraidId))
    .map((grant) => grant.condition?.from ?? 0);
  return Math.min(draftFromMs, ...froms);
}

/** Refuses a condition on an attribute the viewer may not read: its counts would answer by it. */
export function refuseRestrictedCondition({
  compiledWhere,
  protections,
}: {
  compiledWhere: CompiledWhere | undefined;
  protections: Protections;
}): void {
  if (!compiledWhere || !protections.hiddenAttributes?.length) return;
  const isRestricted = restrictedAttributeMatcher(protections);
  const holdsRestricted = restrictedValueMatcher(protections);
  for (const term of braidConditionTermsOf(compiledWhere.tree)) {
    if (!("key" in term)) continue;
    const isValueRestricted =
      term.kind === "attributeEquals" &&
      holdsRestricted({ attribute: term.key, value: term.value });
    if (isRestricted(term.key) || isValueRestricted) {
      refuseWithheldValues({ field: term.key, protections });
    }
  }
}

/** Whether a condition asks for the verified mark. */
export const holdsVerified = (compiledWhere: CompiledWhere | undefined): boolean =>
  compiledWhere !== undefined &&
  braidConditionTermsOf(compiledWhere.tree).some((term) => term.kind === "verified");

/** A tree node as the viewer may read it, without its spend: the dialog shows no cost. */
export function nodeOf({
  node,
  protections,
}: {
  node: SpanTreeNode;
  protections: Protections;
}): SpanTreeNode {
  const row = {
    spanId: node.spanId,
    parentSpanId: node.parentSpanId,
    name: node.name,
    type: node.type,
    startTimeMs: node.startTimeMs,
    endTimeMs: node.endTimeMs,
    durationMs: node.durationMs,
    status: node.status,
    model: node.model,
    toolName: node.toolName ?? null,
    updatedAtMs: node.updatedAtMs ?? null,
  };
  return withoutRestrictedCopies({ row, protections });
}
