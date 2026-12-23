import json
import logging
import os
import re
from bisect import bisect_right
from typing import Any, Literal, Optional

import spacy
import spacy.cli
from langevals_core.base_evaluator import (
    BaseEvaluator,
    EvaluationResult,
    EvaluationResultSkipped,
    EvaluatorEntry,
    EvaluatorSettings,
    SingleEvaluationResult,
)
from langevals_presidio.allcaps_names import (
    could_hold_a_rewritten_name,
    normalisation_justifies_span,
    normalise_allcaps_runs,
)
from langevals_presidio.escaped_line_breaks import cover_escapes, read_escapes
from langevals_presidio.first_person import without_first_person_names
from langevals_presidio.street_address import street_address_recognizer
from langevals_presidio.surname_first import with_whole_surnames
from presidio_analyzer import AnalyzerEngine
from presidio_analyzer.nlp_engine import SpacyNlpEngine
from presidio_anonymizer import AnonymizerEngine
from pydantic import BaseModel, Field

# Presidio's analyzer emits a WARNING for every requested entity that has
# no recognizer in the active language. Our entity list intentionally
# includes language-region specific types (SG_NRIC_FIN, AU_ABN, IN_PAN,
# ...) that are absent from en, so each English call produced ~30 warning
# lines. At lambda invocation volumes this was producing 13+ GB/day of
# CloudWatch noise with no signal value: the "missing recognizer" facts
# are static, not per-request, and known at configuration time.
logging.getLogger("presidio-analyzer").setLevel(logging.ERROR)


PERSON_ENTITY = "PERSON"
LOCATION_ENTITY = "LOCATION"

# The entities spaCy's NER finds, and so the ones that read capitals as a cue.
# LOCATION is here because the model splits a name across both: in Titlecase
# it reads Maria Fernanda as a person and Costa Pereira as a place.
CASE_SENSITIVE_ENTITIES = (PERSON_ENTITY, LOCATION_ENTITY)

# What may sit between a surname written first and the forename after it.
SURNAME_FIRST_GAP = re.compile(r"\s*,\s*")


def _person_starts(results: list[Any]) -> list[int]:
    """Where each first-pass PERSON span starts, sorted, for `_precedes_person`."""
    return sorted(result.start for result in results if result.entity_type == "PERSON")


def _precedes_person(*, content: str, end: int, person_starts: list[int]) -> bool:
    """Whether a comma and a first-pass PERSON span follow `end` (SURNAME, Forename).

    Only the first person after `end` can sit behind a bare comma. The gap is
    matched in place, so no candidate copies the text up to that person.
    """
    at = bisect_right(person_starts, end)
    if at == len(person_starts):
        return False
    gap = SURNAME_FIRST_GAP.match(content, end)
    return gap is not None and gap.end() == person_starts[at]


def _covers(outer: Any, inner: Any) -> bool:
    return outer.start <= inner.start and outer.end >= inner.end


class PresidioPIIDetectionEntry(EvaluatorEntry):
    input: Optional[str] = None
    output: Optional[str] = None


class PresidioEntities(BaseModel):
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
    in_aadhaar: bool = True
    in_vehicle_registration: bool = False
    in_voter: bool = False
    in_passport: bool = False
    br_cpf: bool = True
    ar_cuit: bool = True
    br_pis: bool = True
    ca_sin: bool = True
    cl_rut: bool = True
    mx_curp: bool = True
    mx_rfc: bool = True
    es_nif: bool = True
    es_nie: bool = True
    pt_cc: bool = True
    fr_nir: bool = True
    fr_nif: bool = True
    nl_bsn: bool = True
    be_nrn: bool = True
    pl_pesel: bool = True
    pl_nip: bool = True
    se_personnummer: bool = True
    no_fnr: bool = True
    fi_personal_identity_code: bool = True
    is_kennitala: bool = True
    ee_lt_personal_code: bool = True
    lv_personal_code: bool = True
    cz_sk_birth_number: bool = True
    ro_cnp: bool = True
    si_emso: bool = True
    rs_jmbg: bool = True
    it_fiscal_code: bool = True
    ie_pps: bool = True
    uk_nino: bool = True
    ch_ahv: bool = True
    cn_ric: bool = True
    hk_hkid: bool = True
    tw_national_id: bool = True
    jp_my_number: bool = True
    kr_rrn: bool = True
    my_nric: bool = True
    th_tnin: bool = True
    pk_cnic: bool = True
    lk_nic: bool = True
    tr_tckn: bool = True
    ae_emirates_id: bool = True
    za_id: bool = True
    ru_snils: bool = True


class PresidioPIIDetectionSettings(EvaluatorSettings):
    entities: PresidioEntities = Field(
        default=PresidioEntities(),
        description="The types of PII to check for in the input.",
    )
    min_threshold: float = Field(
        default=0.5,
        description="The minimum confidence required for failing the evaluation on a PII match.",
    )


class PresidioPIIDetectionResult(EvaluationResult):
    score: float = Field(description="Amount of PII detected, 0 means no PII detected")
    passed: Optional[bool] = Field(
        description="If true then no PII was detected, if false then at least one PII was detected",
        default=None,
    )
    raw_response: dict[str, Any]


class PresidioPIIDetectionEvaluator(
    BaseEvaluator[
        PresidioPIIDetectionEntry,
        PresidioPIIDetectionSettings,
        PresidioPIIDetectionResult,
    ]
):
    """
    Detects personally identifiable information in text, including phone numbers, email addresses, and
    social security numbers. It allows customization of the detection threshold and the specific types of PII to check.
    """

    name = "Presidio PII Detection"
    category = "safety"
    env_vars = []
    default_settings = PresidioPIIDetectionSettings()
    docs_url = "https://microsoft.github.io/presidio"
    is_guardrail = True

    @classmethod
    def preload(cls):
        # Try loading in order: 1) as installed package, 2) from cache, 3) download
        model_loaded = False
        cache_dir = os.path.join(os.path.dirname(__file__), ".cache")

        # First, try loading as an installed package (when en-core-web-lg is a dependency)
        try:
            spacy.load("en_core_web_lg")
            model_loaded = True
        except OSError:
            pass

        # Second, try loading from local cache
        if not model_loaded:
            os.makedirs(cache_dir, exist_ok=True)
            try:
                spacy.load(os.path.join(cache_dir, "en_core_web_lg"))
                model_loaded = True
            except OSError:
                pass

        # Last resort: download and cache
        if not model_loaded:
            spacy.cli.download("en_core_web_lg", False, False, "--no-cache-dir")  # type: ignore
            nlp = spacy.load("en_core_web_lg")
            nlp.to_disk(os.path.join(cache_dir, "en_core_web_lg"))

        nlp_engine = SpacyNlpEngine(
            models=[{"lang_code": "en", "model_name": "en_core_web_lg"}]
        )
        cls.analyzer = AnalyzerEngine(nlp_engine=nlp_engine)
        cls.analyzer.registry.add_recognizer(street_address_recognizer())
        cls.word_vectors = nlp_engine.nlp["en"].vocab.vectors
        # Read once here: the set of entities English recognizers serve does not change per call.
        cls.supported_entities = frozenset(
            cls.analyzer.get_supported_entities(language="en")
        )

        super().preload()

    def _results_from_normalised_casing(
        self, *, content: str, entities: list[str], results: list[Any]
    ) -> list[Any]:
        """The `entities` spans only a case-normalised copy of `content` sees.

        `entities` is case-sensitive only: the code, currency and identifier
        recognisers need the capitals. Skipped when no rewritten word sits
        beside another, since no span could pass without one. A one-word span
        counts when a comma and a person from `results` follow it.
        """
        normalised = normalise_allcaps_runs(content)
        if not could_hold_a_rewritten_name(original=content, normalised=normalised):
            return []

        person_starts = _person_starts(results)
        return [
            result
            for result in self.analyzer.analyze(
                text=normalised, entities=entities, language="en"
            )
            if result.score >= self.settings.min_threshold
            and result.entity_type in entities
            and normalisation_justifies_span(
                original=content,
                normalised=normalised,
                start=result.start,
                end=result.end,
                vectors=self.word_vectors,
                precedes_person=_precedes_person(
                    content=content, end=result.end, person_starts=person_starts
                ),
            )
        ]

    def _merge_normalised_results(
        self, *, content: str, entities: list[str], results: list[Any]
    ) -> list[Any]:
        """`results` with the normalised copy's case-sensitive spans folded in.

        Where two case-sensitive spans overlap by cover, only the wider
        survives, so `score` counts each name or place once and redaction
        reaches the whole of it.
        """
        additions = self._results_from_normalised_casing(
            content=content, entities=entities, results=results
        )
        if not additions:
            return results

        case_sensitive = [
            result
            for result in results
            if result.entity_type in CASE_SENSITIVE_ENTITIES
        ]
        kept_additions = [
            addition
            for addition in additions
            if not any(_covers(result, addition) for result in case_sensitive)
        ]
        superseded = {
            id(result)
            for result in case_sensitive
            if any(_covers(addition, result) for addition in kept_additions)
        }
        return [
            result for result in results if id(result) not in superseded
        ] + kept_additions

    def evaluate(self, entry: PresidioPIIDetectionEntry) -> SingleEvaluationResult:
        content = "\n\n".join([entry.input or "", entry.output or ""]).strip()
        try:
            json.loads(content)
            content = (
                content.replace("\\n", "\n").replace("\\t", "\t").replace("\\r", "\r")
            )
            is_valid_json = True
        except:
            is_valid_json = False

        if not content:
            return EvaluationResultSkipped(details="Input and output are both empty")

        settings_entities = self.settings.entities.model_dump()
        entities = [
            info_type.upper()
            for info_type in settings_entities.keys()
            if settings_entities[info_type]
        ]

        if len(content) > 524288:
            raise ValueError(
                "Content exceeds the maximum length of 524288 bytes allowed by PII Detection"
            )

        # Content that is not JSON keeps its escapes; detection reads them (escaped_line_breaks.py).
        detected, runs = (content, []) if is_valid_json else read_escapes(content)
        # Entities with no English recognizer (BR_CPF is proven on the platform side) are dropped;
        # Presidio refuses a request that none of its recognizers can serve.
        entities = [
            entity for entity in entities if entity in self.supported_entities
        ]
        results = (
            self.analyzer.analyze(text=detected, entities=entities, language="en")
            if entities
            else []
        )
        results = [
            result for result in results if result.score >= self.settings.min_threshold
        ]

        case_sensitive = [
            entity for entity in CASE_SENSITIVE_ENTITIES if entity in entities
        ]
        if case_sensitive:
            results = self._merge_normalised_results(
                content=detected, entities=case_sensitive, results=results
            )
        if PERSON_ENTITY in entities:
            results = with_whole_surnames(
                content=detected,
                results=results,
                case_sensitive=CASE_SENSITIVE_ENTITIES,
            )
        results = without_first_person_names(content=detected, results=results)
        results = cover_escapes(results, runs)

        findings = [
            f"{result.entity_type} (likelihood: {result.score})" for result in results
        ]

        anonymizer = AnonymizerEngine()
        anonymized_text = anonymizer.anonymize(
            text=content,
            analyzer_results=results,  # type: ignore
        ).text

        if is_valid_json:
            anonymized_text = (
                anonymized_text.replace("\n", "\\n")
                .replace("\t", "\\t")
                .replace("\r", "\\r")
            )

        serialized_results = [result.to_dict() for result in results]

        return PresidioPIIDetectionResult(
            score=len(results),
            passed=len(results) == 0,
            details=(
                None if len(results) == 0 else f"PII detected: {', '.join(findings)}"
            ),
            raw_response={
                "results": serialized_results,
                "anonymized": anonymized_text,
            },
        )
