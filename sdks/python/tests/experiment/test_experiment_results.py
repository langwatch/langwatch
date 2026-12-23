"""Tests for Experiment.results DataFrame building from platform data."""

import pandas as pd
from langwatch.experiment.experiment import Experiment
from langwatch.experiment.platform_run import (
    ExperimentRunResult,
    ExperimentRunSummary,
    EvaluatorStats,
)


class TestBuildDfFromPlatform:
    """when building a DataFrame from platform API response"""

    def test_single_target_produces_flat_dataframe(self):
        data = {
            "dataset": [
                {
                    "index": 0,
                    "entry": {"question": "what is AI?"},
                    "traceId": "trace_abc",
                    "duration": 1200,
                    "cost": 0.003,
                    "predicted": {"output": "AI is..."},
                },
                {
                    "index": 1,
                    "entry": {"question": "what is ML?"},
                    "traceId": "trace_def",
                    "duration": 800,
                },
            ],
            "evaluations": [
                {
                    "index": 0,
                    "name": "quality",
                    "evaluator": "quality",
                    "score": 0.95,
                    "status": "processed",
                },
                {
                    "index": 1,
                    "name": "quality",
                    "evaluator": "quality",
                    "score": 0.70,
                    "status": "processed",
                },
            ],
        }

        df = Experiment._build_df_from_platform(data)

        assert len(df) == 2
        assert df.index.name == "index"
        assert "question" in df.columns
        assert "trace_id" in df.columns
        assert "duration_ms" in df.columns
        assert "quality" in df.columns
        assert "cost" in df.columns
        assert df.loc[0, "quality"] == 0.95
        assert df.loc[1, "quality"] == 0.70
        assert df.loc[0, "cost"] == 0.003
        assert df.loc[0, "output"] == "AI is..."

    # @scenario "A dataset field named index does not change evaluation attribution"
    def test_a_dataset_index_field_does_not_move_evaluation_scores(self):
        data = {
            "dataset": [
                {"index": 0, "entry": {"invoice": "00042", "index": 1}},
                {"index": 1, "entry": {"invoice": "00043", "index": 0}},
            ],
            "evaluations": [
                {"index": 0, "name": "accuracy", "score": 0.25, "passed": False},
                {"index": 1, "name": "accuracy", "score": 0.90, "passed": True},
            ],
        }

        df = Experiment._build_df_from_platform(data)

        assert df.index.tolist() == [0, 1]
        assert df["invoice"].tolist() == ["00042", "00043"]
        assert df["accuracy"].tolist() == [0.25, 0.90]
        assert df["accuracy_passed"].tolist() == [False, True]

    # @scenario "A dataset field named target does not impersonate a target id"
    def test_a_dataset_target_field_without_target_id_does_not_create_multi_index(self):
        data = {
            "dataset": [
                {"index": 0, "entry": {"q": "a", "target": "input-a"}},
                {"index": 1, "entry": {"q": "b", "target": "input-b"}},
            ],
            "evaluations": [
                {"index": 0, "name": "score", "score": 0.5},
                {"index": 1, "name": "score", "score": 0.75},
            ],
        }

        df = Experiment._build_df_from_platform(data)

        assert df["target"].tolist() == ["input-a", "input-b"]
        assert df.index.tolist() == [0, 1]
        assert df["q"].tolist() == ["a", "b"]
        assert df["score"].tolist() == [0.5, 0.75]

    # @scenario "A dataset target value does not filter platform evaluator scores"
    def test_evaluator_target_matching_ignores_dataset_target_values(self):
        data = {
            "dataset": [
                {"index": 0, "entry": {"q": "a", "target": "input-a"}},
                {"index": 1, "entry": {"q": "b", "target": "input-b"}},
            ],
            "evaluations": [
                {"index": 0, "targetId": "model", "name": "score", "score": 0.5},
                {"index": 1, "targetId": "model", "name": "score", "score": 0.75},
            ],
        }
        df = Experiment._build_df_from_platform(data)
        assert df["target"].tolist() == ["input-a", "input-b"]
        assert df["score"].tolist() == [0.5, 0.75]

    # @scenario "A missing platform target id cannot impersonate a known target"
    def test_input_target_cannot_impersonate_a_platform_target_id(self):
        data = {
            "dataset": [
                {"index": 0, "targetId": "model", "entry": {"q": "a"}},
                {"index": 0, "entry": {"q": "b", "target": "model"}},
            ],
            "evaluations": [
                {"index": 0, "targetId": "model", "name": "score", "score": 0.5}
            ],
        }
        df = Experiment._build_df_from_platform(data)
        assert df["score"].iloc[0] == 0.5
        assert pd.isna(df["score"].iloc[1])

    def test_multi_target_uses_target_as_top_level_index(self):
        data = {
            "dataset": [
                {
                    "index": 0,
                    "entry": {"q": "a"},
                    "traceId": "t1",
                    "duration": 100,
                    "targetId": "gpt-4",
                },
                {
                    "index": 0,
                    "entry": {"q": "a"},
                    "traceId": "t2",
                    "duration": 200,
                    "targetId": "claude",
                },
            ],
            "evaluations": [
                {
                    "index": 0,
                    "name": "score",
                    "evaluator": "score",
                    "targetId": "gpt-4",
                    "score": 0.9,
                    "status": "processed",
                },
                {
                    "index": 0,
                    "name": "score",
                    "evaluator": "score",
                    "targetId": "claude",
                    "score": 0.8,
                    "status": "processed",
                },
            ],
        }

        df = Experiment._build_df_from_platform(data)

        assert isinstance(df.index, pd.MultiIndex)
        assert df.index.names == ["target", "index"]
        assert ("claude", 0) in df.index
        assert ("gpt-4", 0) in df.index
        assert df.loc[("gpt-4", 0), "score"] == 0.9
        assert df.loc[("claude", 0), "score"] == 0.8

    def test_empty_dataset_returns_empty_dataframe(self):
        df = Experiment._build_df_from_platform({"dataset": [], "evaluations": []})
        assert df.empty

    def test_includes_cost_duration_trace_id(self):
        data = {
            "dataset": [
                {
                    "index": 0,
                    "entry": {},
                    "traceId": "t1",
                    "duration": 500,
                    "cost": 0.01,
                },
            ],
            "evaluations": [],
        }

        df = Experiment._build_df_from_platform(data)

        assert df.loc[0, "trace_id"] == "t1"
        assert df.loc[0, "duration_ms"] == 500
        assert df.loc[0, "cost"] == 0.01

    def test_includes_predicted_output(self):
        data = {
            "dataset": [
                {
                    "index": 0,
                    "entry": {},
                    "traceId": "t1",
                    "duration": 100,
                    "predicted": {"output": "hello"},
                },
            ],
            "evaluations": [],
        }

        df = Experiment._build_df_from_platform(data)
        assert df.loc[0, "output"] == "hello"

    def test_multiple_evaluators_create_separate_columns(self):
        data = {
            "dataset": [
                {"index": 0, "entry": {"q": "test"}, "traceId": "t1", "duration": 100},
            ],
            "evaluations": [
                {
                    "index": 0,
                    "name": "faithfulness",
                    "evaluator": "f",
                    "score": 0.9,
                    "status": "processed",
                },
                {
                    "index": 0,
                    "name": "toxicity",
                    "evaluator": "t",
                    "score": 0.1,
                    "passed": True,
                    "status": "processed",
                },
            ],
        }

        df = Experiment._build_df_from_platform(data)

        assert df.loc[0, "faithfulness"] == 0.9
        assert df.loc[0, "toxicity"] == 0.1
        assert df.loc[0, "toxicity_passed"] == True

    def test_errors_included_in_dataframe(self):
        data = {
            "dataset": [
                {
                    "index": 0,
                    "entry": {},
                    "traceId": "t1",
                    "duration": 100,
                    "error": "timeout",
                },
            ],
            "evaluations": [],
        }

        df = Experiment._build_df_from_platform(data)
        assert df.loc[0, "error"] == "timeout"


class TestExperimentRepr:
    """when displaying experiment objects"""

    def test_repr_shows_status_and_progress(self):
        e = Experiment.__new__(Experiment)
        e.name = "my-experiment"
        e.experiment_slug = "my-experiment"
        e.run_id = "abc123"
        e.total = 10
        e.progress = 7
        e.initialized = True
        e._finished = False
        e._run_url = None
        e._cached_results_df = None

        assert "my-experiment" in repr(e)
        assert "running" in repr(e)
        assert "7/10" in repr(e)

    def test_repr_shows_finished(self):
        e = Experiment.__new__(Experiment)
        e.name = "test"
        e.experiment_slug = "test"
        e.run_id = "abc"
        e.total = 5
        e.progress = 5
        e.initialized = True
        e._finished = True
        e._run_url = None
        e._cached_results_df = None

        assert "finished" in repr(e)


class TestExperimentRunResultRepr:
    """when displaying ExperimentRunResult"""

    def test_repr_shows_summary(self):
        result = ExperimentRunResult(
            run_id="abc",
            status="completed",
            passed=8,
            failed=2,
            pass_rate=80.0,
            duration=5000,
            run_url="https://example.com",
            summary=ExperimentRunSummary(
                run_id="abc",
                total_cells=10,
                completed_cells=10,
                failed_cells=2,
                duration=5000,
            ),
        )

        r = repr(result)
        assert "OK" in r
        assert "80.0%" in r
        assert "5.0s" in r

    def test_to_dataframe_with_evaluators(self):
        result = ExperimentRunResult(
            run_id="abc",
            status="completed",
            passed=8,
            failed=2,
            pass_rate=80.0,
            duration=5000,
            run_url="",
            summary=ExperimentRunSummary(
                run_id="abc",
                total_cells=10,
                completed_cells=10,
                failed_cells=2,
                duration=5000,
                evaluators=[
                    EvaluatorStats("e1", "Faithfulness", 8, 2, 80.0, 0.85),
                    EvaluatorStats("e2", "Toxicity", 10, 0, 100.0, 0.05),
                ],
            ),
        )

        df = result.to_dataframe()
        assert len(df) == 2
        assert "evaluator" in df.columns
        assert df.iloc[0]["evaluator"] == "Faithfulness"
        assert df.iloc[0]["pass_rate"] == 80.0


class TestBuildDfFeedback:
    """when people gave thumbs on the run's outputs"""

    verdicts = [
        {
            "id": "f1",
            "rowIndex": 0,
            "targetId": "t",
            "traceId": "trace_a",
            "verdict": "up",
            "comment": "Good",
            "author": {"id": "u1", "name": "Ana"},
        },
        {
            "id": "f2",
            "rowIndex": 0,
            "targetId": "t",
            "traceId": "trace_a",
            "verdict": "down",
            "comment": None,
            "author": None,
        },
        {
            "id": "f3",
            "rowIndex": 1,
            "targetId": "t",
            "traceId": None,
            "verdict": "down",
            "comment": "Rude",
            "author": None,
        },
    ]

    @staticmethod
    def data(entry=None):
        return {
            "dataset": [
                {
                    "index": 0,
                    "entry": entry or {},
                    "traceId": "trace_a",
                    "predicted": {"output": "a"},
                },
                {
                    "index": 1,
                    "entry": entry or {},
                    "traceId": None,
                    "predicted": {"output": "b"},
                },
                {
                    "index": 2,
                    "entry": entry or {},
                    "traceId": "trace_c",
                    "predicted": {"output": "c"},
                },
            ],
            "evaluations": [],
        }

    # @scenario "The Python SDK's DataFrame carries the thumbs people gave on each output"
    def test_each_row_holds_its_own_verdicts(self):
        df = Experiment._build_df_from_platform(self.data(), feedback=self.verdicts)

        assert list(df["thumbs_up"]) == [1, 0, 0]
        assert list(df["thumbs_down"]) == [1, 1, 0]
        assert [[f["id"] for f in fs] for fs in df["feedback"]] == [
            ["f1", "f2"],
            ["f3"],
            [],
        ]
        assert df.attrs["feedback_status"] == "complete"

    # @scenario "The Python SDK's DataFrame carries the thumbs people gave on each output"
    def test_a_dataset_column_named_feedback_keeps_its_values(self):
        df = Experiment._build_df_from_platform(
            self.data({"feedback": "dataset value", "thumbs_up": "kept"}),
            feedback=self.verdicts,
        )

        assert list(df["feedback"]) == ["dataset value"] * 3
        assert list(df["thumbs_up"]) == ["kept"] * 3
        assert df.attrs["feedback_columns"] == {
            "thumbs_up": "_thumbs_up",
            "thumbs_down": "thumbs_down",
            "feedback": "_feedback",
        }
        assert [[f["id"] for f in fs] for fs in df["_feedback"]] == [
            ["f1", "f2"],
            ["f3"],
            [],
        ]
        assert list(df["_thumbs_up"]) == [1, 0, 0]

    # @scenario "The Python SDK matches verdicts by the run's own row, whatever the dataset holds"
    def test_a_dataset_index_field_does_not_move_a_verdict(self):
        data = {
            "dataset": [
                {
                    "index": 0,
                    "entry": {"index": 99},
                    "traceId": None,
                    "predicted": {"output": "a"},
                },
                {
                    "index": 1,
                    "entry": {"index": 98},
                    "traceId": None,
                    "predicted": {"output": "b"},
                },
            ],
            "evaluations": [],
        }
        verdict = {
            "id": "f1",
            "rowIndex": 0,
            "targetId": "t",
            "traceId": None,
            "verdict": "up",
        }

        df = Experiment._build_df_from_platform(data, feedback=[verdict])

        assert list(df["thumbs_up"]) == [1, 0]

    # @scenario "The Python SDK says when the verdicts are partial or could not be read"
    def test_says_when_only_the_newest_verdicts_were_read(self):
        df = Experiment._build_df_from_platform(
            self.data(), feedback=self.verdicts, feedback_status="truncated"
        )

        assert df.attrs["feedback_status"] == "truncated"

    # @scenario "The Python SDK says when the verdicts are partial or could not be read"
    def test_a_run_with_no_rows_still_says_how_the_verdicts_read(self):
        df = Experiment._build_df_from_platform(
            {"dataset": [], "evaluations": []},
            feedback=[],
            feedback_status="unavailable",
        )

        assert df.empty
        assert df.attrs["feedback_status"] == "unavailable"
        assert df.attrs["feedback_columns"] == {
            "thumbs_up": "thumbs_up",
            "thumbs_down": "thumbs_down",
            "feedback": "feedback",
        }

    def test_a_run_with_no_rows_and_no_feedback_read_has_no_feedback_attrs(self):
        df = Experiment._build_df_from_platform({"dataset": [], "evaluations": []})

        assert "feedback_status" not in df.attrs

    # @scenario "The Python SDK says when the verdicts are partial or could not be read"
    def test_a_refused_feedback_read_answers_none_marked_unavailable(self, monkeypatch):
        from langwatch.experiment import _results_df

        class Refused:
            is_success = False
            status_code = 403

        class Client:
            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def get(self, url, headers):
                self.url = url
                return Refused()

        monkeypatch.setattr(_results_df, "create_client", lambda timeout: Client())

        feedback, status = _results_df.fetch_run_feedback(
            endpoint="https://lw.test", api_key="k", experiment="my exp", run_id="run_1"
        )

        assert (feedback, status) == ([], "unavailable")

    # @scenario "The Python SDK says when the verdicts are partial or could not be read"
    def test_reads_the_feedback_route_and_its_truncation(self, monkeypatch):
        from langwatch.experiment import _results_df

        seen = {}

        class Ok:
            is_success = True
            status_code = 200

            def json(self):
                return {"feedback": [{"id": "f1"}], "isTruncated": True}

        class Client:
            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def get(self, url, headers):
                seen["url"] = url
                return Ok()

        monkeypatch.setattr(_results_df, "create_client", lambda timeout: Client())

        feedback, status = _results_df.fetch_run_feedback(
            endpoint="https://lw.test", api_key="k", experiment="my exp", run_id="run_1"
        )

        assert (
            seen["url"]
            == "https://lw.test/api/v1/experiments/my%20exp/runs/run_1/feedback"
        )
        assert (feedback, status) == ([{"id": "f1"}], "truncated")

    # @scenario "The Python SDK's DataFrame carries the thumbs people gave on each output"
    def test_no_feedback_columns_when_no_feedback_was_read(self):
        df = Experiment._build_df_from_platform(self.data())

        assert "thumbs_up" not in df.columns
