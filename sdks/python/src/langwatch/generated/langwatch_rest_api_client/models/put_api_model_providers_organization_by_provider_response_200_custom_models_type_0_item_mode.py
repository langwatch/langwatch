from enum import Enum


class PutApiModelProvidersOrganizationByProviderResponse200CustomModelsType0ItemMode(str, Enum):
    CHAT = "chat"
    EMBEDDING = "embedding"

    def __str__(self) -> str:
        return str(self.value)
