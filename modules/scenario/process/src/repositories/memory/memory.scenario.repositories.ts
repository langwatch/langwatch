import type { ScenarioRepositories } from "../scenario.repositories.ts";
import { MemoryResultAtomsRepository } from "./memory.result-atoms.repository.ts";
import { MemoryRunConfigurationsRepository } from "./memory.run-configurations.repository.ts";
import { MemoryScenarioBatchStopRepository } from "./memory.scenario-batch-stop.repository.ts";
import { MemoryScenarioCancellationRepository } from "./memory.scenario-cancellation.repository.ts";
import { MemoryScenarioRateLimitRepository } from "./memory.scenario-rate-limit.repository.ts";
import { MemoryScenarioTabStoreRepository } from "./memory.scenario-tab-store.repository.ts";
import { MemoryScenarioRepository } from "./memory.scenario.repository.ts";
import { MemorySimulationRunProcessingRepository } from "./memory.simulation-run-processing.repository.ts";
import { MemorySimulationStoredErrorRepository } from "./memory.simulation-stored-error.repository.ts";
import { MemorySimulationRepository } from "./memory.simulation.repository.ts";
import { MemoryStalledSimulationRunRepository } from "./memory.stalled-simulation-run.repository.ts";
import { MemoryVoiceNonceRepository } from "./memory.voice-nonce.repository.ts";

/** The Scenario aggregate and its run stores with no datastore behind them. */
export class MemoryScenarioRepositories {
  static readonly requires = [] as const;

  /** Every run read answers from the one fold the run processing writes into. */
  static create(): ScenarioRepositories {
    const simulationRunProcessing = MemorySimulationRunProcessingRepository.create();
    const { runs } = simulationRunProcessing;
    return {
      scenarios: MemoryScenarioRepository.create(),
      simulationRunProcessing,
      stalledRuns: MemoryStalledSimulationRunRepository.create({ runs }),
      storedErrors: MemorySimulationStoredErrorRepository.create({ runs }),
      tabs: MemoryScenarioTabStoreRepository.create(),
      resultAtoms: MemoryResultAtomsRepository.create({ runs }),
      runConfigurations: MemoryRunConfigurationsRepository.create({ runs }),
      voiceNonces: MemoryVoiceNonceRepository.create(),
      simulations: MemorySimulationRepository.create({ runs }),
      rateLimits: MemoryScenarioRateLimitRepository.create(),
      cancellations: MemoryScenarioCancellationRepository.create(),
      batchStops: MemoryScenarioBatchStopRepository.create(),
    };
  }
}
