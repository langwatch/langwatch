"""Evaluators the LangWatch app runs itself, listed in the catalogue next to langevals' own.

langevals serves no route for these: the app answers them (the PII model, ADR-211). Only their
settings, inputs and result shape are declared here, so the generated catalogue keeps one source.
"""

from typing import Any, Optional

from langevals_core.base_evaluator import (
    BaseEvaluator,
    EvaluationResult,
    EvaluatorEntry,
    EvaluatorSettings,
    SingleEvaluationResult,
)
from pydantic import BaseModel, Field


class PIIDetectionEntry(EvaluatorEntry):
    input: Optional[str] = None
    output: Optional[str] = None


class PIIEntities(BaseModel):
    credit_card: bool = True
    crypto: bool = True
    email_address: bool = True
    iban_code: bool = True
    ip_address: bool = True
    location: bool = False
    person: bool = False
    phone_number: bool = True
    medical_license: bool = True
    us_bank_number: bool = False
    us_driver_license: bool = False
    us_itin: bool = False
    us_passport: bool = False
    us_ssn: bool = False
    uk_nhs: bool = False
    sg_nric_fin: bool = False
    au_abn: bool = False
    au_acn: bool = False
    au_tfn: bool = False
    au_medicare: bool = False
    in_pan: bool = False
    in_aadhaar: bool = False
    in_vehicle_registration: bool = False
    in_voter: bool = False
    in_passport: bool = False


class PIIDetectionSettings(EvaluatorSettings):
    entities: PIIEntities = Field(
        default=PIIEntities(),
        description="The types of PII to check for in the input.",
    )
    min_threshold: float = Field(
        default=0.5,
        description="The minimum confidence required for failing the evaluation on a PII match.",
    )


class PIIDetectionResult(EvaluationResult):
    score: float = Field(description="Amount of PII detected, 0 means no PII detected")
    passed: Optional[bool] = Field(
        description="If true then no PII was detected, if false then at least one PII was detected",
        default=None,
    )
    raw_response: dict[str, Any]


class PIIDetectionEvaluator(
    BaseEvaluator[PIIDetectionEntry, PIIDetectionSettings, PIIDetectionResult]
):
    """
    Detects personally identifiable information in text, such as phone numbers, email addresses,
    credit card numbers and names, with the LangWatch PII model. Needs a paid plan on LangWatch
    Cloud, or the PII model endpoint on a self-hosted deployment.
    """

    name = "PII Detection"
    category = "safety"
    env_vars = []
    default_settings = PIIDetectionSettings()
    docs_url = "https://docs.langwatch.ai/api-reference/evaluators/pii-detection"
    is_guardrail = True

    def evaluate(self, entry: PIIDetectionEntry) -> SingleEvaluationResult:
        raise NotImplementedError("The LangWatch app runs PII detection on the PII model.")


# Catalogue key per evaluator. The key is the wire id stored configs and API callers use.
APP_EVALUATORS = {"presidio/pii_detection": PIIDetectionEvaluator}
