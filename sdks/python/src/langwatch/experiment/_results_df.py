"""Build a per-row results DataFrame from the evaluations-v3 ``/results`` response.

Both the SDK-driven ``Experiment`` and the server-side ``run()`` helpers (platform
experiments and studio workflows) fetch the same ``{dataset, evaluations}`` payload
and turn it into the same per-row DataFrame. Keeping the builder in one place means
every entry point returns an identical column shape.
"""

import logging
from typing import Any, Dict, List, Literal, Optional, Set, Tuple, TYPE_CHECKING
from urllib.parse import quote

from langwatch.http_client import create_client
from langwatch.utils.auth import build_request_headers

if TYPE_CHECKING:
    import pandas as pd

logger = logging.getLogger(__name__)

# How long the optional verdicts read may take before the results return without them.
FEEDBACK_READ_TIMEOUT_SECONDS = 15

FeedbackStatus = Literal["complete", "truncated", "unavailable"]
"""All verdicts were read, only the newest (the server caps a read), or none could be read."""


def fetch_run_feedback(
    *, endpoint: str, api_key: str, experiment: str, run_id: str
) -> Tuple[List[Dict[str, Any]], FeedbackStatus]:
    """Read people's thumbs on a run's outputs; a refused or failed read answers none."""
    url = (
        f"{endpoint}/api/v1/experiments/{quote(experiment, safe='')}"
        f"/runs/{quote(run_id, safe='')}/feedback"
    )
    try:
        with create_client(timeout=FEEDBACK_READ_TIMEOUT_SECONDS) as client:
            response = client.get(url, headers=build_request_headers(api_key))
        if not response.is_success:
            logger.warning(
                "Run %s feedback is unavailable (%s)", run_id, response.status_code
            )
            return [], "unavailable"
        body = response.json()
        status: FeedbackStatus = "truncated" if body.get("isTruncated") else "complete"
        if status == "truncated":
            logger.warning(
                "Run %s feedback is truncated to the newest verdicts", run_id
            )
        return list(body.get("feedback") or []), status
    except Exception:
        logger.warning("Run %s feedback is unavailable", run_id)
        return [], "unavailable"


def build_results_df(
    data: Dict[str, Any],
    feedback: Optional[List[Dict[str, Any]]] = None,
    feedback_status: Optional[FeedbackStatus] = None,
) -> "pd.DataFrame":
    """Build a DataFrame from the platform API response (ExperimentRunWithItems).

    With ``feedback``, rows get thumbs columns named in ``df.attrs["feedback_columns"]``
    and ``df.attrs["feedback_status"]`` says whether every verdict was read.
    """
    # Imported lazily so importing langwatch.experiment / langwatch.workflow does
    # not require pandas; it is only needed when reading per-row results back.
    import pandas as pd

    dataset_entries = data.get("dataset", [])
    evaluations = data.get("evaluations", [])

    if not dataset_entries:
        empty = pd.DataFrame()
        if feedback is not None:
            empty.attrs["feedback_columns"] = _feedback_columns([], evaluations)
            empty.attrs["feedback_status"] = feedback_status or "complete"
        return empty

    # Build base rows from dataset entries
    rows: List[Dict[str, Any]] = []
    # The run's own row, trace and target, kept apart: a dataset field may share their names.
    keys: List[Tuple[Any, str, Optional[str]]] = []
    for entry in dataset_entries:
        keys.append(
            (entry.get("index", 0), entry.get("traceId") or "", entry.get("targetId"))
        )
        entry_data = entry.get("entry", {})
        row: dict[str, Any] = dict(entry_data) if isinstance(entry_data, dict) else {}
        # The DataFrame index is the platform row identity, not an input field.
        row["index"] = entry.get("index", 0)
        # Output from the target
        predicted = entry.get("predicted")
        if predicted is not None:
            row["output"] = (
                predicted.get("output", predicted)
                if isinstance(predicted, dict)
                else predicted
            )
        row["trace_id"] = entry.get("traceId", "")
        row["duration_ms"] = entry.get("duration", 0)
        cost = entry.get("cost")
        if cost is not None:
            row["cost"] = cost
        error = entry.get("error")
        if error:
            row["error"] = error
        target_id = entry.get("targetId")
        if target_id:
            row["target"] = target_id
        rows.append(row)

    columns: Optional[Dict[str, str]] = None
    if feedback is not None:
        columns = _feedback_columns(rows, evaluations)
        _join_feedback(rows, keys, feedback, columns)

    df = pd.DataFrame(rows)
    if df.empty:
        return df

    # Match target-specific scores against the untouched platform keys. If no rows
    # carry a targetId, the legacy single-target response is matched by row index.
    target_ids = {key[2] for key in keys if key[2]}
    platform_targets = pd.Series([key[2] for key in keys], index=df.index)
    # Pivot evaluation scores into columns
    for ev in evaluations:
        idx = ev.get("index")
        name = ev.get("name") or ev.get("evaluator", "")
        if idx is None or not name:
            continue
        mask = df["index"] == idx
        target_id = ev.get("targetId")
        if target_id and target_ids:
            mask = mask & (platform_targets == target_id)
        score = ev.get("score")
        if score is not None:
            df.loc[mask, name] = score
        passed = ev.get("passed")
        if passed is not None:
            df.loc[mask, f"{name}_passed"] = passed

    # Set up proper indexing. Only the run's own target ids group rows: a dataset field
    # merely named "target" is data, not a target the run was made against.
    if len(target_ids) > 1 and "index" in df.columns:
        # Multi-target: use (target, index) MultiIndex for natural grouping
        df = df.set_index(["target", "index"]).sort_index()
    elif "index" in df.columns:
        df = df.set_index("index")

    if columns is not None:
        df.attrs["feedback_columns"] = columns
        df.attrs["feedback_status"] = feedback_status or "complete"
    return df


def _feedback_columns(
    rows: List[Dict[str, Any]], evaluations: List[Dict[str, Any]]
) -> Dict[str, str]:
    """Column names for the thumbs, each prefixed with ``_`` until no dataset or score column has it."""
    taken: Set[str] = {key for row in rows for key in row}
    for ev in evaluations:
        name = ev.get("name") or ev.get("evaluator", "")
        if name:
            taken.update({name, f"{name}_passed"})
    columns: Dict[str, str] = {}
    for base in ("thumbs_up", "thumbs_down", "feedback"):
        name = base
        while name in taken:
            name = f"_{name}"
        taken.add(name)
        columns[base] = name
    return columns


def _join_feedback(
    rows: List[Dict[str, Any]],
    keys: List[Tuple[Any, str, Optional[str]]],
    feedback: List[Dict[str, Any]],
    columns: Dict[str, str],
) -> None:
    """Put each person's thumb on its row: by target and trace, or by target and row untraced.

    Adds ``thumbs_up`` and ``thumbs_down`` counts and a ``feedback`` list of the verdicts.
    """
    up, down, listed = columns["thumbs_up"], columns["thumbs_down"], columns["feedback"]
    for row in rows:
        row[up] = 0
        row[down] = 0
        row[listed] = []
    keyed = list(zip(rows, keys))
    for verdict in feedback:
        target_id = verdict.get("targetId")
        trace_id = verdict.get("traceId")
        row_index = verdict.get("rowIndex")
        of_target = [(r, k) for r, k in keyed if (k[2] or target_id) == target_id]
        if trace_id:
            matching = [(r, k) for r, k in of_target if k[1] == trace_id]
        else:
            matching = [(r, k) for r, k in of_target if not k[1] and k[0] == row_index]
        # Rows that share a trace keep their own verdicts, told apart by row.
        same_row = [(r, k) for r, k in matching if k[0] == row_index]
        found = (same_row or matching or [None])[0]
        if found is None:
            continue
        row = found[0]
        row[listed].append(verdict)
        if verdict.get("verdict") == "up":
            row[up] += 1
        elif verdict.get("verdict") == "down":
            row[down] += 1
