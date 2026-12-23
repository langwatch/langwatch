from enum import Enum


class GetApiCreditsResponse200Payer(str, Enum):
    CREDITS = "credits"
    MONTHLY_BILL = "monthly_bill"
    NONE = "none"
    UNKNOWN = "unknown"

    def __str__(self) -> str:
        return str(self.value)
