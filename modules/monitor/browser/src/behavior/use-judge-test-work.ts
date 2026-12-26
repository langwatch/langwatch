/**
 * What a member does under Test it, held by the evaluator's page: the source, their rows and edits,
 * their query and the answers. A first save hands it to the page it opens.
 * @see modules/monitor/specs/evaluator-editor.feature
 */
import { useEffect, useRef, useState } from "react";

import { type JudgeTestAnswers, type JudgeTestRow, withRowEdit } from "../model/judge-test-rows.ts";
import { TYPED_ROWS, TYPED_SOURCE } from "../model/judge-test-source.ts";
import {
  forgetTestWorkOf,
  handedTestWorkOf,
  handTestWork,
  type JudgeTestWork,
  type SourceEdits,
} from "../model/judge-test-work.ts";

const blankRow = (id: string): JudgeTestRow => ({ id, values: {}, expected: "", isTyped: true });

/** Typed rows open on a few blank ones; every other source has none of its own. */
function startEditsOf(source: string): SourceEdits {
  const count = source === TYPED_SOURCE ? TYPED_ROWS : 0;
  const added = Array.from({ length: count }, (_, index) => blankRow(`typed-${index}`));
  return { edits: {}, added };
}

const editsOf = (work: JudgeTestWork, source: string) => work.edits[source] ?? startEditsOf(source);

/** The work with one source's rows changed; every other source keeps its own. */
function withEdits({
  work,
  source,
  change,
}: {
  work: JudgeTestWork;
  source: string;
  change: (held: SourceEdits) => SourceEdits;
}): JudgeTestWork {
  return { ...work, edits: { ...work.edits, [source]: change(editsOf(work, source)) } };
}

export function useJudgeTestWork({ evaluatorId }: { evaluatorId: string | undefined }) {
  const [work, setWork] = useState<JudgeTestWork>(() => handedTestWorkOf(evaluatorId));
  const latest = useRef(work);
  useEffect(() => {
    latest.current = work;
  });
  useEffect(() => {
    if (evaluatorId === undefined) return undefined;
    return () => forgetTestWorkOf(evaluatorId);
  }, [evaluatorId]);

  return {
    work,
    pick: (source: string) => setWork((held) => ({ ...held, source })),
    answer: (change: (held: JudgeTestAnswers) => JudgeTestAnswers) =>
      setWork((held) => ({ ...held, answers: change(held.answers) })),
    query: (next: NonNullable<JudgeTestWork["query"]>) =>
      setWork((held) =>
        held.query?.statement === next.statement && held.query.level === next.level
          ? held
          : { ...held, query: next },
      ),
    rowsOf: (source: string) => {
      const write = (change: (held: SourceEdits) => SourceEdits) =>
        setWork((held) => withEdits({ work: held, source, change }));
      return {
        ...editsOf(work, source),
        edit: (cell: { rowId: string; variable?: string; text: string }) =>
          write((held) => ({ ...held, edits: withRowEdit({ edits: held.edits, ...cell }) })),
        add: () =>
          setWork((held) => ({
            ...withEdits({
              work: held,
              source,
              change: ({ edits, added }) => ({
                edits,
                added: [...added, blankRow(`added-${held.addedCount}`)],
              }),
            }),
            addedCount: held.addedCount + 1,
          })),
        remove: (rowId: string) =>
          write((held) => ({ ...held, added: held.added.filter(({ id }) => id !== rowId) })),
      };
    },
    /** Hands everything to the page of the evaluator just created. */
    handTo: (createdId: string) =>
      handTestWork({ evaluatorId: createdId, work: latest.current }),
  };
}

export type JudgeTestWorkState = ReturnType<typeof useJudgeTestWork>;
export type SourceRows = ReturnType<JudgeTestWorkState["rowsOf"]>;
