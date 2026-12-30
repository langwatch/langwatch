from enum import Enum


class UpdateOrganizationResponse200DirectorySeat(str, Enum):
    FULL = "FULL"
    LITE = "LITE"

    def __str__(self) -> str:
        return str(self.value)
