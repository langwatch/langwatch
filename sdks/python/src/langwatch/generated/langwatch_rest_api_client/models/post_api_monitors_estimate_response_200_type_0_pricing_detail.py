from enum import Enum


class PostApiMonitorsEstimateResponse200Type0PricingDetail(str, Enum):
    HOSTED_OFF = "hosted_off"
    OWN_MODEL = "own_model"
    OWN_UNAVAILABLE = "own_unavailable"
    ROUTED_JUDGE_PRICE = "routed_judge_price"

    def __str__(self) -> str:
        return str(self.value)
