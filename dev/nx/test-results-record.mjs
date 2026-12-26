// Loaded into the main Vitest process by the launcher (patches/vitest@5.0.5.patch): keeps
// the end of its output and, when it exits, hands both to recordPass. Workers inherit the
// import but not the variable, so there it does nothing.
import { RUN_VARIABLE, recordPass } from "./test-results.mjs";

const KEPT_OUTPUT = 16_384;
const planned = process.env[RUN_VARIABLE];
delete process.env[RUN_VARIABLE];

if (planned !== undefined) {
  const run = JSON.parse(planned);
  const write = process.stdout.write;
  let output = "";
  process.stdout.write = function kept(chunk, ...rest) {
    output = (output + String(chunk)).slice(-KEPT_OUTPUT);

    return write.call(this, chunk, ...rest);
  };
  process.on("exit", (code) => {
    try {
      const { because } = recordPass({ run, code, output });
      if (because !== undefined)
        process.stderr.write(`vitest: this pass will not be reused, ${because}\n`);
    } catch (error) {
      process.stderr.write(`vitest: this pass will not be reused: ${error.message}\n`);
    }
  });
}
