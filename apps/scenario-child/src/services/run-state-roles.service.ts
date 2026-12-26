/**
 * The simulated user and the judge of a run with hooks, shown the run's note each turn (ADR-237).
 * Thin platform wrappers: the scenario library itself does not change (ADR-180).
 * @see modules/scenario/specs/scenario-run-hooks.feature
 */

import * as ScenarioRunner from "@langwatch/scenario";

import { type RunNote, runNoteText } from "../rules/run-note.rules.ts";

type RunNoteReader = () => RunNote;

/** The input with the run's note appended as a system message, when the note has any text. */
function withRunNote({
  input,
  note,
}: {
  input: ScenarioRunner.AgentInput;
  note: RunNote;
}): ScenarioRunner.AgentInput {
  const content = runNoteText(note);
  if (!content) return input;
  const message: ScenarioRunner.AgentInput["messages"][number] = { role: "system", content };
  return { ...input, messages: [...input.messages, message] };
}

/** The user simulator, reading the note as it stands when its turn starts. */
export class StateAwareUserSimulatorAgent extends ScenarioRunner.UserSimulatorAgentAdapter {
  name: string;
  role = ScenarioRunner.AgentRole.USER;

  constructor(
    private readonly inner: ScenarioRunner.AgentAdapter,
    private readonly readNote: RunNoteReader,
  ) {
    super();
    this.name = inner.name ?? "UserSimulatorAgent";
  }

  call(input: ScenarioRunner.AgentInput): ReturnType<ScenarioRunner.AgentAdapter["call"]> {
    return this.inner.call(withRunNote({ input, note: this.readNote() }));
  }
}

/** The judge, reading the note as it stands when its turn starts; its criteria are the inner's. */
export class StateAwareJudgeAgent extends ScenarioRunner.JudgeAgentAdapter {
  name: string;
  role = ScenarioRunner.AgentRole.JUDGE;
  criteria: string[];

  constructor(
    private readonly inner: ScenarioRunner.JudgeAgentAdapter,
    private readonly readNote: RunNoteReader,
  ) {
    super();
    this.name = inner.name ?? "JudgeAgent";
    this.criteria = inner.criteria;
  }

  call(input: ScenarioRunner.AgentInput): ReturnType<ScenarioRunner.AgentAdapter["call"]> {
    return this.inner.call(withRunNote({ input, note: this.readNote() }));
  }
}

/** Gives the simulated user and the judge of a run with hooks the run's note. */
export class RunStateRolesService {
  static create({ readNote }: { readNote: RunNoteReader }): RunStateRolesService {
    return new RunStateRolesService(readNote);
  }

  private constructor(private readonly readNote: RunNoteReader) {}

  /** The simulated user and the judge, each shown the run's note on every turn. */
  wrap({
    userSimulator,
    judge,
  }: {
    userSimulator: ScenarioRunner.AgentAdapter;
    judge: ScenarioRunner.JudgeAgentAdapter;
  }): { userSimulator: StateAwareUserSimulatorAgent; judge: StateAwareJudgeAgent } {
    return {
      userSimulator: new StateAwareUserSimulatorAgent(userSimulator, this.readNote),
      judge: this.wrapJudge(judge),
    };
  }

  /** The judge alone, for a red team run whose attacker plays the user and is left as it is. */
  wrapJudge(judge: ScenarioRunner.JudgeAgentAdapter): StateAwareJudgeAgent {
    return new StateAwareJudgeAgent(judge, this.readNote);
  }
}
