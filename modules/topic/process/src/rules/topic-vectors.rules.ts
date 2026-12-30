/**
 * The vector arithmetic topic clustering compares with: numpy's mean, scipy's cosine distance and
 * numpy's 95th percentile (method linear), in the order those libraries sum. Pure. ADR-262.
 * @see modules/topic/specs/topic-window-clustering.feature
 */

/** Every embedding is padded with zeros or cut to this many dimensions, as langevals does. */
export const TOPIC_EMBEDDING_DIMENSIONS = 1536;

/** An embedding at the fixed size, held as float32: providers answer float32 values. */
export function fixedSizeEmbedding(embedding: readonly number[]): Float32Array {
  const fixed = new Float32Array(TOPIC_EMBEDDING_DIMENSIONS);
  const length = Math.min(embedding.length, TOPIC_EMBEDDING_DIMENSIONS);
  for (let d = 0; d < length; d++) fixed[d] = embedding[d]!;
  return fixed;
}

/** `np.mean(vectors, axis=0)`: a sequential sum per dimension, then one division. */
export function centroidOf(vectors: readonly ArrayLike<number>[]): Float64Array {
  const dimensions = vectors[0]?.length ?? 0;
  const sum = new Float64Array(dimensions);
  for (const vector of vectors) {
    for (let d = 0; d < dimensions; d++) sum[d] = sum[d]! + vector[d]!;
  }
  for (let d = 0; d < dimensions; d++) sum[d] = sum[d]! / vectors.length;
  return sum;
}

/** `cdist([u], [v], "cosine")`: one minus the clipped cosine; a zero vector gives NaN. */
export function cosineDistance(u: ArrayLike<number>, v: ArrayLike<number>): number {
  let dot = 0;
  let normU = 0;
  let normV = 0;
  for (let d = 0; d < u.length; d++) {
    dot += u[d]! * v[d]!;
    normU += u[d]! * u[d]!;
    normV += v[d]! * v[d]!;
  }
  let cosine = dot / (Math.sqrt(normU) * Math.sqrt(normV));
  if (Math.abs(cosine) > 1) cosine = cosine > 0 ? 1 : -1;
  return 1 - cosine;
}

/** `np.percentile(values, 95)` with numpy 1.26's linear method; any NaN gives NaN. */
export function percentile95(values: readonly number[]): number {
  if (values.length === 0 || values.some((value) => Number.isNaN(value))) return NaN;
  const sorted = values.toSorted((a, b) => a - b);
  const n = sorted.length;
  const quantile = 95 / 100;
  const virtualIndex = n * quantile + (1 + quantile * (1 - 1 - 1)) - 1;
  const previous = Math.min(Math.max(Math.floor(virtualIndex), 0), n - 1);
  const next = Math.min(previous + 1, n - 1);
  const gamma = virtualIndex - Math.floor(virtualIndex);
  const a = sorted[previous]!;
  const b = sorted[next]!;
  const difference = b - a;
  return gamma >= 0.5 ? b - difference * (1 - gamma) : a + difference * gamma;
}

/** A group's centroid and the 95th percentile of its members' cosine distance to it. */
export function centroidAndP95(vectors: readonly ArrayLike<number>[]): {
  centroid: Float64Array;
  p95: number;
} {
  const centroid = centroidOf(vectors);
  const distances = vectors.map((vector) => cosineDistance(vector, centroid));
  return { centroid, p95: percentile95(distances) };
}
