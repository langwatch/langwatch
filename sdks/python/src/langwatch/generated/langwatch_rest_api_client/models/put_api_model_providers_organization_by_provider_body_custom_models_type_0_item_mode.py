from enum import Enum


class PutApiModelProvidersOrganizationByProviderBodyCustomModelsType0ItemMode(str, Enum):
    CHAT = "chat"
    EMBEDDING = "embedding"

    def __str__(self) -> str:
        return str(self.value)
