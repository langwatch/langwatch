from enum import Enum


class BanStaffAccessEmailDomainsResponse200BannedItemVia(str, Enum):
    AGENT = "agent"
    OPS = "ops"

    def __str__(self) -> str:
        return str(self.value)
