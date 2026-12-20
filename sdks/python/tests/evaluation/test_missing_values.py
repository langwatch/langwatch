"""Evaluation requests built from pandas rows must encode as valid JSON."""

import json

import httpx
import numpy as np
import pandas as pd

from langwatch.evaluation import _prepare_data, evaluate


def _encode(data):
    params = _prepare_data(slug="langevals/exact_match", name=None, data=data)
    request = httpx.Request("POST", params["url"], json=params["json"])
    return json.loads(request.content)


class TestMissingValues:
    # @scenario "A NaN cell is sent as null"
    def test_sends_nan_cells_as_null(self):
        body = _encode(
            {
                "input": "q",
                "output": float("nan"),
                "contexts": ["a", float("nan")],
                "expected_contexts": [None, "b"],
                "expected_output": pd.NA,
                "contexts_seen_at": pd.NaT,
            }
        )

        assert body["data"]["output"] is None
        assert body["data"]["contexts"] == ["a", ""]
        assert body["data"]["expected_contexts"] == ["", "b"]
        assert body["data"]["expected_output"] is None
        assert body["data"]["contexts_seen_at"] is None

    # @scenario "Numpy and other non-JSON values are sent as their JSON form"
    def test_sends_numpy_and_unknown_values_as_json(self):
        class Opaque:
            def __str__(self):
                return "opaque"

        body = _encode({"input": np.int64(3), "output": Opaque()})

        assert body["data"]["input"] == 3
        assert body["data"]["output"] == "opaque"

    # @scenario "A value that cannot be encoded returns an error result"
    def test_returns_an_error_result_for_unencodable_data(self):
        cyclic: dict = {"input": "q"}
        cyclic["self"] = cyclic

        result = evaluate("langevals/exact_match", data=cyclic)

        assert result.status == "error"
