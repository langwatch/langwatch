/**
 * Exact checks in How to judge: the check picked, then its own form (ADR-247 for Query result).
 * Exact match picks the two fields it compares in the query itself.
 * @see modules/monitor/specs/online-evaluation-editor-exact-checks.feature
 */
import {
  exactCheckMissingOf,
  isExactCheck,
  type JudgeDraft,
} from "@langwatch/monitor-contract/draft";

import type { QueryFixes } from "../../behavior/query-fixes.ts";
import { useProjectFields } from "../../behavior/use-project-fields.ts";
import { withEngine } from "../../model/judge-engine-pick.ts";
import { missingVariablesOf } from "../../model/judge-missing-variables.ts";
import { useMonitorHost } from "../../model/monitor-host.ts";
import { variableMappingSourcesOf } from "../../model/online-evaluation-variable-mapping.ts";
import { ComparedFields } from "../blocks/compared-fields.tsx";
import { ExactCheckPicker, ExactChecksBody } from "../blocks/exact-checks-body.tsx";
import { QueryJudgeBody } from "../blocks/query-judge-body.tsx";

/** The two fields Exact match compares, among the ones the project's traces carry. */
function ComparedQueryFields({ projectId, query }: { projectId: string; query: QueryFixes }) {
  const fields = useProjectFields({ projectId });
  const offersSpanOutputs = useMonitorHost().isEditorEnabled() === true;
  const { level } = query;
  return (
    <ComparedFields
      parts={query.parts}
      level={level}
      sources={variableMappingSourcesOf({ level, fields, offersSpanOutputs })}
      disabled={!query.isEditable}
      closed={query.closed}
      onChange={query.onChange}
    />
  );
}

export function ExactChecksJudge({
  projectId,
  judge,
  onChange,
  variables,
  columnError,
  error,
  query,
  isMicrobatchEnabled,
  onShowCode,
}: {
  projectId: string;
  judge: JudgeDraft;
  onChange: (judge: JudgeDraft) => void;
  variables: readonly string[];
  columnError: string | undefined;
  error: string | undefined;
  /** The query before the judge; absent on an evaluator's own page. */
  query: QueryFixes | undefined;
  isMicrobatchEnabled: boolean;
  onShowCode: (() => void) | undefined;
}) {
  const { engine } = judge;
  if (engine !== "query" && !isExactCheck(engine)) return null;
  const level = query?.level ?? "trace";
  return (
    <>
      <ExactCheckPicker
        value={engine}
        onChange={(picked) => onChange(withEngine({ judge, engine: picked, variables }))}
        offersQueryResult={query !== undefined}
        isMicrobatchEnabled={isMicrobatchEnabled}
      />
      {engine === "query" ? (
        <QueryJudgeBody
          judge={judge.query}
          onChange={(next) => onChange({ ...judge, query: next })}
          variables={variables}
          error={columnError}
        />
      ) : (
        <ExactChecksBody
          check={engine}
          checks={judge.exact}
          onChange={(exact) => onChange({ ...judge, exact })}
          error={error}
          missing={exactCheckMissingOf({ check: engine, checks: judge.exact, variables })[0]}
          fix={query?.missing(missingVariablesOf({ judge, variables, level }))}
          compared={query && <ComparedQueryFields projectId={projectId} query={query} />}
          onShowCode={onShowCode}
        />
      )}
    </>
  );
}
