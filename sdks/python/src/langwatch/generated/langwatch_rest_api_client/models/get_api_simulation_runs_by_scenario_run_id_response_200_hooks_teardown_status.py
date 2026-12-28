from enum import Enum


class GetApiSimulationRunsByScenarioRunIdResponse200HooksTeardownStatus(str, Enum):
    FAILED = "failed"
    NOT_RUN = "not_run"
    OK = "ok"
    SKIPPED = "skipped"
    TIMED_OUT = "timed_out"

    def __str__(self) -> str:
        return str(self.value)
