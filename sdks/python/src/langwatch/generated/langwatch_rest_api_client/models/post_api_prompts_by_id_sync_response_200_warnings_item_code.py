from enum import Enum


class PostApiPromptsByIdSyncResponse200WarningsItemCode(str, Enum):
    MODEL_SHUTTING_DOWN = "model_shutting_down"
    MODEL_SHUT_DOWN = "model_shut_down"

    def __str__(self) -> str:
        return str(self.value)
