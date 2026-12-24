"""The evaluator's address classes are the shared corpus, as the Go and TypeScript halves are."""

import json
from pathlib import Path

import pytest

from langevals_core.egress import classify

CORPUS = next(
    parent / "pkg" / "ssrf" / "testdata" / "address_vectors.json"
    for parent in Path(__file__).resolve().parents
    if (parent / "pkg" / "ssrf" / "testdata" / "address_vectors.json").exists()
)
VECTORS = json.loads(CORPUS.read_text())["vectors"]


@pytest.mark.parametrize("vector", VECTORS, ids=[v["addr"] for v in VECTORS])
def test_an_address_is_classified_as_the_corpus_says(vector):
    assert classify(vector["addr"]) == vector["category"]


@pytest.mark.parametrize(
    "address", ["::ffff:127.0.0.1", "::ffff:100.64.0.1", "64:ff9b::7f00:1", "64:ff9b::808:808"]
)
def test_mapped_and_translated_forms_are_never_global(address):
    assert classify(address) != "global"
