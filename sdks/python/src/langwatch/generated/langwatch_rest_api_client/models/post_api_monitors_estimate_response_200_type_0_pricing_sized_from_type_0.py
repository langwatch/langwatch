from enum import Enum


class PostApiMonitorsEstimateResponse200Type0PricingSizedFromType0(str, Enum):
    DEFAULT = "default"
    SAMPLE = "sample"

    def __str__(self) -> str:
        return str(self.value)
