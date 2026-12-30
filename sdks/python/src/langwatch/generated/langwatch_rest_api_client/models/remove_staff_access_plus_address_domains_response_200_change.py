from enum import Enum


class RemoveStaffAccessPlusAddressDomainsResponse200Change(str, Enum):
    ALLOW = "allow"
    REMOVE = "remove"

    def __str__(self) -> str:
        return str(self.value)
