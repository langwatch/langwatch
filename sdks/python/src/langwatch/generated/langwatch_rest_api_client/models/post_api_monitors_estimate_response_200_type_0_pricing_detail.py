from enum import Enum


class PostApiMonitorsEstimateResponse200Type0PricingDetail(str, Enum):
    OWN_MODEL = "own_model"
    ROUTED_JUDGE_PRICE = "routed_judge_price"

    def __str__(self) -> str:
        return str(self.value)
