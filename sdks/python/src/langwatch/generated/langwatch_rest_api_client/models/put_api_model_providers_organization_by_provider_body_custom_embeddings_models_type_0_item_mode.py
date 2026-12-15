from enum import Enum


class PutApiModelProvidersOrganizationByProviderBodyCustomEmbeddingsModelsType0ItemMode(str, Enum):
    CHAT = "chat"
    EMBEDDING = "embedding"

    def __str__(self) -> str:
        return str(self.value)
