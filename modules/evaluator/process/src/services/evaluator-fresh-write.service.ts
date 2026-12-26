import { EvaluatorReadStaleError } from "../repositories/evaluator.repository.ts";

/** Reads and writes of one change before it gives up to the other writers. */
const WRITE_ATTEMPTS = 5;

/** Runs a read and the write made from it again while another write lands between the two. */
export class EvaluatorFreshWriteService {
  private constructor() {}

  static create(): EvaluatorFreshWriteService {
    return new EvaluatorFreshWriteService();
  }

  async run<Result>(readAndWrite: () => Promise<Result>): Promise<Result> {
    for (let attempt = 1; attempt < WRITE_ATTEMPTS; attempt += 1) {
      try {
        return await readAndWrite();
      } catch (error) {
        if (!(error instanceof EvaluatorReadStaleError)) throw error;
      }
    }
    return readAndWrite();
  }
}
