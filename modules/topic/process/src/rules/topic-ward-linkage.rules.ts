/**
 * Ward linkage and flat clusters exactly as scipy computes them: `pdist`, the nearest-neighbour
 * chain of `linkage(X, "ward")` with its stable sort and `label()` renumbering, and
 * `fcluster(Z, t, criterion="distance")`. Pure. ADR-262 decision 4.
 * @see modules/topic/specs/topic-window-clustering.feature
 */
import { TooFewItemsToLinkError } from "@langwatch/topic-contract";

/** One merge: the two cluster ids (smaller first), the height and the merged size. */
export type LinkageRow = readonly [left: number, right: number, height: number, size: number];

/** Where the distance between items i and j (i != j) sits in a condensed matrix of n items. */
function condensedIndex(n: number, i: number, j: number): number {
  if (i < j) return n * i - (i * (i + 1)) / 2 + (j - i - 1);
  return n * j - (j * (j + 1)) / 2 + (i - j - 1);
}

/** The condensed Euclidean distance matrix, each pair summed in index order as scipy does. */
export function pdistEuclidean(vectors: readonly ArrayLike<number>[]): Float64Array {
  const n = vectors.length;
  const distances = new Float64Array((n * (n - 1)) / 2);
  let k = 0;
  for (let i = 0; i < n; i++) {
    const a = vectors[i]!;
    for (let j = i + 1; j < n; j++) {
      const b = vectors[j]!;
      let sum = 0;
      for (let d = 0; d < a.length; d++) {
        const diff = a[d]! - b[d]!;
        sum += diff * diff;
      }
      distances[k++] = Math.sqrt(sum);
    }
  }
  return distances;
}

/** Lance-Williams for Ward on non-squared distances, evaluated left to right as scipy does. */
function wardDistance({
  dXi,
  dYi,
  dXy,
  sizeX,
  sizeY,
  sizeI,
}: {
  dXi: number;
  dYi: number;
  dXy: number;
  sizeX: number;
  sizeY: number;
  sizeI: number;
}): number {
  const t = 1.0 / (sizeX + sizeY + sizeI);
  return Math.sqrt(
    (sizeI + sizeX) * t * dXi * dXi + (sizeI + sizeY) * t * dYi * dYi - sizeI * t * dXy * dXy,
  );
}

/** scipy's `_hierarchy.label`: rows renamed to their current roots, new ids n, n+1, ... */
function relabel(rows: [number, number, number, number][], n: number): void {
  const parent = new Int32Array(2 * n - 1);
  const size = new Int32Array(2 * n - 1).fill(1);
  for (let i = 0; i < parent.length; i++) parent[i] = i;
  let nextLabel = n;
  const find = (start: number): number => {
    let root = start;
    while (parent[root] !== root) root = parent[root]!;
    let x = start;
    while (parent[x] !== root) {
      const next = parent[x]!;
      parent[x] = root;
      x = next;
    }
    return root;
  };
  for (const row of rows) {
    const xRoot = find(row[0]);
    const yRoot = find(row[1]);
    row[0] = Math.min(xRoot, yRoot);
    row[1] = Math.max(xRoot, yRoot);
    parent[xRoot] = nextLabel;
    parent[yRoot] = nextLabel;
    const merged = size[xRoot]! + size[yRoot]!;
    size[nextLabel] = merged;
    nextLabel += 1;
    row[3] = merged;
  }
}

/** The nearest-neighbour chain's working state; `size[i] === 0` marks a merged-away cluster. */
type ChainState = {
  n: number;
  distances: Float64Array;
  size: Int32Array;
  chain: Int32Array;
  chainLength: number;
  y: number;
};

/** The active cluster nearest to `x`, starting from `currentMin`; the first index wins a tie. */
function nearestActiveTo({
  state,
  x,
  currentMin,
}: {
  state: ChainState;
  x: number;
  currentMin: number;
}): number {
  let min = currentMin;
  for (let i = 0; i < state.n; i++) {
    if (state.size[i] === 0 || x === i) continue;
    const distance = state.distances[condensedIndex(state.n, x, i)]!;
    if (distance < min) {
      min = distance;
      state.y = i;
    }
  }
  return min;
}

/** Grows the chain until its last two clusters are each other's nearest; at most n links. */
function closeChain({ state }: { state: ChainState }): { x: number; currentMin: number } {
  for (let link = 0; link < state.n; link++) {
    const x = state.chain[state.chainLength - 1]!;
    let currentMin = Infinity;
    if (state.chainLength > 1) {
      state.y = state.chain[state.chainLength - 2]!;
      currentMin = state.distances[condensedIndex(state.n, x, state.y)]!;
    }
    currentMin = nearestActiveTo({ state, x, currentMin });
    if (state.chainLength > 1 && state.y === state.chain[state.chainLength - 2]) {
      return { x, currentMin };
    }
    state.chain[state.chainLength] = state.y;
    state.chainLength += 1;
  }
  throw new Error("Ward nearest-neighbour chain did not close within n links");
}

/** Updates every active cluster's distance to the merged cluster `y` (x merged into it). */
function updateWardDistances({
  state,
  x,
  y,
  dXy,
  sizeX,
  sizeY,
}: {
  state: ChainState;
  x: number;
  y: number;
  dXy: number;
  sizeX: number;
  sizeY: number;
}): void {
  const { n, distances, size } = state;
  for (let i = 0; i < n; i++) {
    const sizeI = size[i]!;
    if (sizeI === 0 || i === y) continue;
    const iy = condensedIndex(n, i, y);
    distances[iy] = wardDistance({
      dXi: distances[condensedIndex(n, i, x)]!,
      dYi: distances[iy]!,
      dXy,
      sizeX,
      sizeY,
      sizeI,
    });
  }
}

/** `linkage(vectors, "ward")`: scipy's nearest-neighbour chain over the condensed matrix. */
export function wardLinkage(vectors: readonly ArrayLike<number>[]): LinkageRow[] {
  const n = vectors.length;
  if (n < 2) throw new TooFewItemsToLinkError(n);
  const state: ChainState = {
    n,
    distances: pdistEuclidean(vectors),
    size: new Int32Array(n).fill(1),
    chain: new Int32Array(n),
    chainLength: 0,
    y: 0,
  };
  const rows: [number, number, number, number][] = [];
  for (let k = 0; k < n - 1; k++) {
    if (state.chainLength === 0) {
      state.chainLength = 1;
      state.chain[0] = state.size.findIndex((s) => s > 0);
    }
    const closed = closeChain({ state });
    state.chainLength -= 2;
    const x = Math.min(closed.x, state.y);
    const y = Math.max(closed.x, state.y);
    state.y = y;
    const sizeX = state.size[x]!;
    const sizeY = state.size[y]!;
    rows.push([x, y, closed.currentMin, sizeX + sizeY]);
    state.size[x] = 0;
    state.size[y] = sizeX + sizeY;
    updateWardDistances({ state, x, y, dXy: closed.currentMin, sizeX, sizeY });
  }
  // numpy's mergesort is stable, as Array.prototype.toSorted is.
  const ordered = rows
    .map((row, index) => ({ row, index }))
    .toSorted((a, b) => a.row[2] - b.row[2] || a.index - b.index)
    .map(({ row }) => row);
  relabel(ordered, n);
  return ordered;
}

/** The first of `left`, `right` that is an unvisited merge node, marked visited; -1 when none. */
function nextUnvisitedChild({
  left,
  right,
  n,
  visited,
}: {
  left: number;
  right: number;
  n: number;
  visited: Uint8Array;
}): number {
  for (const child of [left, right]) {
    if (child >= n && !visited[child]) {
      visited[child] = 1;
      return child;
    }
  }
  return -1;
}

/** The highest merge under each node, as scipy's `get_max_dist_for_each_cluster`. */
function maxDistances(rows: readonly LinkageRow[], n: number): Float64Array {
  const maxDistance = new Float64Array(n - 1);
  const visited = new Uint8Array(2 * n - 1);
  const stack = new Int32Array(n);
  let k = 0;
  stack[0] = 2 * n - 2;
  while (k >= 0) {
    const root = stack[k]! - n;
    const [left, right, height] = rows[root]!;
    const child = nextUnvisitedChild({ left, right, n, visited });
    if (child !== -1) {
      stack[++k] = child;
      continue;
    }
    let max = height;
    if (left >= n && maxDistance[left - n]! > max) max = maxDistance[left - n]!;
    if (right >= n && maxDistance[right - n]! > max) max = maxDistance[right - n]!;
    maxDistance[root] = max;
    k -= 1;
  }
  return maxDistance;
}

/** Labels the leaves among `left`, `right`; a leaf outside any leader opens its own cluster. */
function labelLeaves({
  left,
  right,
  n,
  labels,
  clusters,
  hasLeader,
}: {
  left: number;
  right: number;
  n: number;
  labels: Int32Array;
  clusters: number;
  hasLeader: boolean;
}): number {
  let count = clusters;
  for (const leaf of [left, right]) {
    if (leaf >= n) continue;
    if (!hasLeader) count += 1;
    labels[leaf] = count;
  }
  return count;
}

/** `fcluster(Z, cutoff, criterion="distance")`: labels 1..k in scipy's depth-first order. */
export function flatClustersByDistance(rows: readonly LinkageRow[], cutoff: number): Int32Array {
  const n = rows.length + 1;
  const labels = new Int32Array(n);
  const maxDistance = maxDistances(rows, n);
  const visited = new Uint8Array(2 * n - 1);
  const stack = new Int32Array(n);
  let k = 0;
  stack[0] = 2 * n - 2;
  let clusters = 0;
  let leader = -1;
  while (k >= 0) {
    const root = stack[k]! - n;
    const [left, right] = rows[root]!;
    if (leader === -1 && maxDistance[root]! <= cutoff) {
      leader = root;
      clusters += 1;
    }
    const child = nextUnvisitedChild({ left, right, n, visited });
    if (child !== -1) {
      stack[++k] = child;
      continue;
    }
    clusters = labelLeaves({ left, right, n, labels, clusters, hasLeader: leader !== -1 });
    if (leader === root) leader = -1;
    k -= 1;
  }
  return labels;
}
