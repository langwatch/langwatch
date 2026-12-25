from enum import Enum


class GetApiModelProvidersOrganizationResponse200ProvidersItemCustomEmbeddingsModelsType0ItemMode(str, Enum):
    CHAT = "chat"
    EMBEDDING = "embedding"

    def __str__(self) -> str:
        return str(self.value)
