"""Build a per-row results DataFrame from the evaluations-v3 ``/results`` response.

Both the SDK-driven ``Experiment`` and the server-side ``run()`` helpers (platform
experiments and studio workflows) fetch the same ``{dataset, evaluations}`` payload
and turn it into the same per-row DataFrame. Keeping the builder in one place means
every entry point returns an identical column shape.
"""

from typing import Any, Dict, List, Literal, Optional, Set, Tuple, TYPE_CHECKING
from urllib.parse import quote

from langwatch.http_client import create_client
from langwatch.utils.auth import build_request_headers

if TYPE_CHECKING:
    import pandas as pd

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
        with create_client(timeout=30) as client:
            response = client.get(url, headers=build_request_headers(api_key))
        if not response.is_success:
            return [], "unavailable"
        body = response.json()
        status: FeedbackStatus = "truncated" if body.get("isTruncated") else "complete"
        return list(body.get("feedback") or []), status
    except Exception:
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
        return pd.DataFrame()

    # Build base rows from dataset entries
    rows: List[Dict[str, Any]] = []
    for entry in dataset_entries:
        row: Dict[str, Any] = {"index": entry.get("index", 0)}
        # Flatten entry data
        entry_data = entry.get("entry", {})
        if isinstance(entry_data, dict):
            for k, v in entry_data.items():
                row[k] = v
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
        _join_feedback(rows, feedback, columns)

    df = pd.DataFrame(rows)
    if df.empty:
        return df

    # Pivot evaluation scores into columns
    for ev in evaluations:
        idx = ev.get("index")
        name = ev.get("name") or ev.get("evaluator", "")
        if idx is None or not name:
            continue
        mask = df["index"] == idx
        target_id = ev.get("targetId")
        if target_id and "target" in df.columns:
            mask = mask & (df["target"] == target_id)
        score = ev.get("score")
        if score is not None:
            df.loc[mask, name] = score
        passed = ev.get("passed")
        if passed is not None:
            df.loc[mask, f"{name}_passed"] = passed

    # Set up proper indexing
    if "target" in df.columns and len(df["target"].unique()) > 1:
        # Multi-target: use (target, index) MultiIndex for natural grouping
        if "index" in df.columns:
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
    rows: List[Dict[str, Any]], feedback: List[Dict[str, Any]], columns: Dict[str, str]
) -> None:
    """Put each person's thumb on its row: by target and trace, or by target and row untraced.

    Adds ``thumbs_up`` and ``thumbs_down`` counts and a ``feedback`` list of the verdicts.
    """
    up, down, listed = columns["thumbs_up"], columns["thumbs_down"], columns["feedback"]
    for row in rows:
        row[up] = 0
        row[down] = 0
        row[listed] = []
    for verdict in feedback:
        target_id = verdict.get("targetId")
        trace_id = verdict.get("traceId")
        row_index = verdict.get("rowIndex")
        of_target = [r for r in rows if r.get("target", target_id) == target_id]
        if trace_id:
            matching = [r for r in of_target if r.get("trace_id") == trace_id]
        else:
            matching = [
                r
                for r in of_target
                if not r.get("trace_id") and r["index"] == row_index
            ]
        # Rows that share a trace keep their own verdicts, told apart by row.
        same_row = [r for r in matching if r["index"] == row_index]
        row = (same_row or matching or [None])[0]
        if row is None:
            continue
        row[listed].append(verdict)
        if verdict.get("verdict") == "up":
            row[up] += 1
        elif verdict.get("verdict") == "down":
            row[down] += 1
