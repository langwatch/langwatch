"""Records the scipy and numpy answers the TypeScript topic clustering is tested against.

Run from the repository root (ADR-262):
  uv run --no-project --with "scipy==1.17.1" --with "numpy==1.26.4" \
    python services/langevals/scripts/record_topic_ward_fixtures.py

The vectors come from a seeded SplitMix64 and Box-Muller generator and are stored as float32,
base64, so the tests read exactly what scipy read. build_hierarchy and calculate_centroid_and_distance are read from the langevals source
and run as they are, with scipy, so the hierarchy fixture is langevals' own answer.
"""

import ast
import base64
import json
import math
import pathlib

import numpy as np
from scipy.cluster.hierarchy import fcluster, linkage
from scipy.spatial.distance import cdist

ROOT = pathlib.Path(__file__).resolve().parents[3]
LANGEVALS = ROOT / "services/langevals/evaluators/topic_clustering/langevals_topic_clustering"
OUT = ROOT / "modules/topic/process/src/rules/__tests__/fixtures/ward-fixtures.json"
MASK = (1 << 64) - 1


class SplitMix64:
    def __init__(self, seed: int):
        self.state = seed & MASK

    def next(self) -> int:
        self.state = (self.state + 0x9E3779B97F4A7C15) & MASK
        z = self.state
        z = ((z ^ (z >> 30)) * 0xBF58476D1CE4E5B9) & MASK
        z = ((z ^ (z >> 27)) * 0x94D049BB133111EB) & MASK
        return z ^ (z >> 31)

    def uniform(self) -> float:
        # 53 high bits, in (0, 1]
        return ((self.next() >> 11) + 1) / 9007199254740992.0

    def normal(self) -> float:
        u1, u2 = self.uniform(), self.uniform()
        return math.sqrt(-2.0 * math.log(u1)) * math.cos(2.0 * math.pi * u2)


def clustered_vectors(seed, n, dim, centers, noise, duplicates):
    """Unit vectors around `centers` random centres, float32 like a provider's answer."""
    rng = SplitMix64(seed)
    middles = [[rng.normal() for _ in range(dim)] for _ in range(centers)]
    vectors = []
    for i in range(n):
        if vectors and rng.uniform() <= duplicates:
            vectors.append(list(vectors[int(rng.uniform() * len(vectors)) % len(vectors)]))
            continue
        middle = middles[i % centers]
        raw = [m + noise * rng.normal() for m in middle]
        norm = math.sqrt(sum(x * x for x in raw))
        vectors.append([float(np.float32(x / norm)) for x in raw])
    return vectors


def langevals_functions():
    """build_hierarchy and calculate_centroid_and_distance, executed from their source."""
    scope = {"np": np, "cdist": cdist, "linkage": linkage, "fcluster": fcluster}
    constants = (LANGEVALS / "constants.py").read_text()
    exec(constants, scope)
    for file, name in [("utils.py", "calculate_centroid_and_distance"), ("batch_clustering.py", "build_hierarchy")]:
        tree = ast.parse((LANGEVALS / file).read_text())
        node = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == name)
        node.returns = None
        for arg in node.args.args:
            arg.annotation = None
        scope["Trace"] = dict
        scope["TraceWithEmbeddings"] = dict
        exec(compile(ast.Module(body=[node], type_ignores=[]), file, "exec"), scope)
    return scope["build_hierarchy"], scope["calculate_centroid_and_distance"]


DATASETS = [
    {"name": "small", "seed": 7, "n": 12, "dim": 3, "centers": 3, "noise": 0.4, "duplicates": 0.0},
    {"name": "duplicates", "seed": 11, "n": 80, "dim": 8, "centers": 4, "noise": 0.3, "duplicates": 0.6},
    {"name": "topics", "seed": 23, "n": 300, "dim": 16, "centers": 6, "noise": 0.25, "duplicates": 0.05},
    {"name": "wide", "seed": 42, "n": 1000, "dim": 32, "centers": 12, "noise": 0.35, "duplicates": 0.05},
]
CUTOFFS = [0.5, 1, 2, 4]


def main():
    build_hierarchy, centroid_and_distance = langevals_functions()
    fixtures = []
    for spec in DATASETS:
        params = {k: v for k, v in spec.items() if k != "name"}
        vectors = clustered_vectors(**params)
        Z = linkage(vectors, "ward")
        labels = {str(c): fcluster(Z, c, criterion="distance").tolist() for c in CUTOFFS}
        topic_labels = labels["4"]
        groups = {}
        for index, label in enumerate(topic_labels):
            groups.setdefault(label, []).append(index)
        stats = []
        for label in sorted(groups):
            members = [{"embeddings": vectors[i]} for i in groups[label]]
            centroid, p95 = centroid_and_distance(members)
            stats.append({"members": groups[label], "centroid": centroid.tolist(), "p95": float(p95)})
        # Texts repeat for duplicated vectors, so the distinct-text rule is exercised.
        traces = [{"trace_id": str(i), "input": "text " + str(round(v[0], 3)), "embeddings": v} for i, v in enumerate(vectors)]
        hierarchy = build_hierarchy(traces, 4, True, maximum_p95_distance=1, with_subtopics=True)
        hierarchy_ids = [
            [[int(t["trace_id"]) for t in subtopic] for subtopic in topic.values()]
            for topic in hierarchy.values()
        ]
        fixtures.append({
            **spec,
            "vectors": base64.b64encode(np.array(vectors, dtype="<f4").tobytes()).decode(),
            "texts": [t["input"] for t in traces],
            "linkage": Z.tolist(),
            "labels": labels,
            "clusters": stats,
            "hierarchy": hierarchy_ids,
        })
    OUT.write_text(json.dumps({"scipy": __import__("scipy").__version__, "numpy": np.__version__, "datasets": fixtures}))
    print(f"wrote {OUT}")


if __name__ == "__main__":
    main()
