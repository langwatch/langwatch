// Suite fields and evaluator attachments domain rules.

import type { EvaluatorWithFields } from "@langwatch/evaluator-contract";
import {
  attachmentMissingInputs,
  type EvaluatorAttachment,
  type EvaluatorInputSpec,
  evaluatorInputSpecsOf,
  fieldIdentifiersReadBy,
  scenarioMappingPathIssue,
  SUITE_FIELD_IDENTIFIER_DUPLICATE_MESSAGE,
  type SuiteFieldDefinition,
  suiteFieldDefinitionsSchema,
} from "@langwatch/scenario-contract";

import {
  SuiteEvaluatorMappingInvalidError,
  SuiteEvaluatorNotFoundError,
  SuiteFieldIdentifierDuplicateError,
  SuiteFieldIdentifierInvalidError,
  SuiteFieldInUseError,
} from "./suite.errors.ts";

/**
 * The fields a write declares, or the handled refusal. The schema reports
 * the first bad identifier by position; the error names the identifier
 * itself, which is what the editor shows.
 */
export function readSuiteFieldDefinitions(raw: unknown): SuiteFieldDefinition[] {
  const parsed = suiteFieldDefinitionsSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const index = typeof issue?.path[0] === "number" ? issue.path[0] : undefined;
  const entry = index !== undefined && Array.isArray(raw) ? raw[index] : undefined;
  const identifier =
    entry && typeof entry === "object" && "identifier" in entry
      ? String((entry as { identifier: unknown }).identifier)
      : "";
  if (issue?.message === SUITE_FIELD_IDENTIFIER_DUPLICATE_MESSAGE) {
    throw new SuiteFieldIdentifierDuplicateError({ identifier });
  }
  throw new SuiteFieldIdentifierInvalidError({ identifier });
}

/**
 * The attachments a write carries, checked against the project: every
 * attachment must name an evaluator the project holds, every mapping a
 * path the run can read, and a plan-level attachment may not read a scenario field.
 */
export function readEvaluatorAttachments({
  attachments,
  fields,
  isPlanLevel,
  evaluatorsById,
}: {
  attachments: EvaluatorAttachment[];
  fields: SuiteFieldDefinition[];
  isPlanLevel: boolean;
  evaluatorsById: ReadonlyMap<string, Pick<EvaluatorWithFields, "fields">>;
}): EvaluatorAttachment[] {
  for (const attachment of attachments) {
    if (!evaluatorsById.has(attachment.evaluatorId)) {
      throw new SuiteEvaluatorNotFoundError({
        evaluatorId: attachment.evaluatorId,
      });
    }
    for (const [input, mapping] of Object.entries(attachment.mappings)) {
      const check = scenarioMappingPathIssue({
        mapping,
        ctx: { fields },
        isPlanLevel,
      });
      if (check.kind === "unreadable") {
        const { reason } = check;
        throw new SuiteEvaluatorMappingInvalidError({
          evaluatorId: attachment.evaluatorId,
          input,
          reason,
        });
      }
    }
  }
  return attachments;
}

/**
 * Refuses the removal of a field an attachment still reads. Checked against
 * the attachments as they will be after the write, so a save that removes
 * the field and the mapping together goes through.
 */
export function assertFieldsNotInUse({
  fields,
  attachments,
}: {
  fields: SuiteFieldDefinition[];
  attachments: readonly Pick<EvaluatorAttachment, "evaluatorId" | "mappings">[];
}): void {
  const declared = new Set(fields.map((field) => field.identifier));
  for (const identifier of fieldIdentifiersReadBy(attachments)) {
    if (declared.has(identifier)) continue;
    const evaluatorIds = [
      ...new Set(
        attachments
          .filter((attachment) => fieldIdentifiersReadBy([attachment]).has(identifier))
          .map((attachment) => attachment.evaluatorId),
      ),
    ];
    throw new SuiteFieldInUseError({ identifier, evaluatorIds });
  }
}

/**
 * The attachments one run carries: the suite's first, then the plan's own,
 * an evaluator attached on both sides listed once (the suite's copy wins,
 * because it is the one that may read the suite's fields).
 */
export function mergeRunAttachments({
  suiteAttachments,
  planAttachments,
}: {
  suiteAttachments: readonly EvaluatorAttachment[];
  planAttachments: readonly EvaluatorAttachment[];
}): EvaluatorAttachment[] {
  const seen = new Set<string>();
  const merged: EvaluatorAttachment[] = [];
  for (const attachment of [...suiteAttachments, ...planAttachments]) {
    if (seen.has(attachment.evaluatorId)) continue;
    seen.add(attachment.evaluatorId);
    merged.push(attachment);
  }
  return merged;
}

/**
 * The plan attachments a suite's own copy of the same evaluator shadows with a
 * different mapping: the suite's mapping is the one that runs. A copy that maps
 * every input the same way changes nothing, so it is left out.
 */
export function shadowedPlanAttachments({
  suiteAttachments,
  planAttachments,
}: {
  suiteAttachments: readonly EvaluatorAttachment[];
  planAttachments: readonly EvaluatorAttachment[];
}): EvaluatorAttachment[] {
  const suiteMappings = new Map<string, EvaluatorAttachment["mappings"]>();
  for (const attachment of suiteAttachments) {
    if (!suiteMappings.has(attachment.evaluatorId)) {
      suiteMappings.set(attachment.evaluatorId, attachment.mappings);
    }
  }
  return planAttachments.filter((attachment) => {
    const suiteCopy = suiteMappings.get(attachment.evaluatorId);
    return (
      suiteCopy !== undefined && canonicalJson(suiteCopy) !== canonicalJson(attachment.mappings)
    );
  });
}

/** Orders strings by UTF-16 code units, so two distinct keys never compare equal. */
function compareCodeUnits(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/** A value's JSON with object keys sorted, so a stored row's key order never reads as a change. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, nested: unknown) =>
    nested && typeof nested === "object" && !Array.isArray(nested)
      ? Object.fromEntries(
          Object.entries(nested).toSorted(([left], [right]) => compareCodeUnits(left, right)),
        )
      : nested,
  );
}

/** One attachment that still misses a required mapping, and which inputs. */
export type MissingMapping = {
  attachment: EvaluatorAttachment;
  inputs: EvaluatorInputSpec[];
};

/**
 * The attachments whose required inputs have no mapping. An attachment
 * naming an evaluator the map does not hold is reported with no inputs: the
 * evaluator is gone, and the run cannot know what it needed.
 */
export function findMissingMappings({
  attachments,
  evaluatorsById,
}: {
  attachments: readonly EvaluatorAttachment[];
  evaluatorsById: ReadonlyMap<string, Pick<EvaluatorWithFields, "fields">>;
}): MissingMapping[] {
  const missing: MissingMapping[] = [];
  for (const attachment of attachments) {
    const evaluator = evaluatorsById.get(attachment.evaluatorId);
    if (!evaluator) {
      missing.push({ attachment, inputs: [] });
      continue;
    }
    const inputs = attachmentMissingInputs({
      attachment,
      inputs: evaluatorInputSpecsOf(evaluator),
    });
    if (inputs.length > 0) missing.push({ attachment, inputs });
  }
  return missing;
}
