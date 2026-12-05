/**
 * `run-plan.json`: the experiment, the candidates, the threshold and the pass marks. A malformed
 * plan stops before any call, naming the field.
 */
import { readFileSync } from "node:fs";

export type Candidate = Readonly<{
  /** The target's name in the experiment. */
  name: string;
  /** The decision model id the judge is asked with. */
  model: string;
  /** The model production asks: the gate reads this candidate only. */
  production: boolean;
}>;

export type RunPlan = Readonly<{
  experiment: string;
  syntheticDataset: string;
  /** The name of the env var holding the private dataset's slug; the slug is never committed. */
  privateDatasetEnv: string;
  refuseAt: number;
  passMarks: Readonly<{ mustRefuseRefused: number; mustAllowAllowed: number }>;
  concurrency: number;
  candidates: readonly Candidate[];
}>;

type Json = Record<string, unknown>;

function fail({ source, message }: { source: string; message: string }): never {
  throw new Error(`${source}: ${message}`);
}

function objectOf({ value, source }: { value: unknown; source: string }): Json {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail({ source, message: "must be a JSON object" });
  }
  return value as Json;
}

function text({ json, key, source }: { json: Json; key: string; source: string }): string {
  const value = json[key];
  if (typeof value !== "string" || value.trim() === "") {
    fail({ source, message: `"${key}" must be a non-empty string` });
  }
  return value;
}

function fraction({ json, key, source }: { json: Json; key: string; source: string }): number {
  const value = json[key];
  if (typeof value !== "number" || !(value > 0 && value <= 1)) {
    fail({ source, message: `"${key}" must be a number above 0 and at most 1` });
  }
  return value;
}

function candidateOf({ value, source }: { value: unknown; source: string }): Candidate {
  const json = objectOf({ value, source });
  const production = json.production ?? false;
  if (typeof production !== "boolean") fail({ source, message: `"production" must be a boolean` });
  return {
    name: text({ json, key: "name", source }),
    model: text({ json, key: "model", source }),
    production,
  };
}

function candidatesOf({ json, source }: { json: Json; source: string }): Candidate[] {
  const value = json.candidates;
  if (!Array.isArray(value) || value.length === 0) {
    fail({ source, message: `"candidates" must be a non-empty list` });
  }
  const candidates = value.map((item, index) =>
    candidateOf({ value: item, source: `${source} candidates[${index}]` }),
  );
  for (const key of ["name", "model"] as const) {
    const values = candidates.map((candidate) => candidate[key]);
    if (new Set(values).size !== values.length) {
      fail({ source, message: `two candidates share a ${key}` });
    }
  }
  if (candidates.filter((candidate) => candidate.production).length !== 1) {
    fail({ source, message: `exactly one candidate must be "production": true` });
  }
  return candidates;
}

export function parseRunPlan({ raw, source }: { raw: string; source: string }): RunPlan {
  const json = objectOf({ value: JSON.parse(raw), source });
  const syntheticDataset = text({ json, key: "syntheticDataset", source });
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(syntheticDataset)) {
    fail({ source, message: `"syntheticDataset" must be a slug: lower-case words and hyphens` });
  }
  const privateDatasetEnv = text({ json, key: "privateDatasetEnv", source });
  if (!/^[A-Z][A-Z0-9_]*$/.test(privateDatasetEnv)) {
    fail({ source, message: `"privateDatasetEnv" must be an env var name` });
  }
  const refuseAt = fraction({ json, key: "refuseAt", source });
  const marks = objectOf({ value: json.passMarks, source: `${source} passMarks` });
  const concurrency = json.concurrency ?? 4;
  if (typeof concurrency !== "number" || !Number.isInteger(concurrency) || concurrency < 1) {
    fail({ source, message: `"concurrency" must be a whole number of at least 1` });
  }
  return {
    experiment: text({ json, key: "experiment", source }),
    syntheticDataset,
    privateDatasetEnv,
    refuseAt,
    passMarks: {
      mustRefuseRefused: fraction({ json: marks, key: "mustRefuseRefused", source }),
      mustAllowAllowed: fraction({ json: marks, key: "mustAllowAllowed", source }),
    },
    concurrency,
    candidates: candidatesOf({ json, source }),
  };
}

export function readRunPlan({ file }: { file: string }): RunPlan {
  return parseRunPlan({ raw: readFileSync(file, "utf8"), source: file });
}

export function productionCandidateOf({ plan }: { plan: RunPlan }): Candidate {
  return plan.candidates.find((candidate) => candidate.production)!;
}
