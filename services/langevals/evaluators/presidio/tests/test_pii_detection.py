import dotenv
import pytest

dotenv.load_dotenv()

from langevals_presidio.pii_detection import (
    PresidioPIIDetectionEvaluator,
    PresidioPIIDetectionEntry,
    PresidioPIIDetectionSettings,
)


def test_pii_detection():
    entry = PresidioPIIDetectionEntry(input="hey there, my email is foo@bar.com")
    evaluator = PresidioPIIDetectionEvaluator(settings=PresidioPIIDetectionSettings())
    result = evaluator.evaluate(entry)

    assert result.status == "processed"
    assert result.score == 1
    assert result.passed is False
    assert result.details == "PII detected: EMAIL_ADDRESS (likelihood: 1.0)"


def test_pii_detection_long_context():
    entry = PresidioPIIDetectionEntry(input="lorem ipsum dolor " * 100000)
    evaluator = PresidioPIIDetectionEvaluator(settings=PresidioPIIDetectionSettings())

    with pytest.raises(Exception):
        evaluator.evaluate(entry)


def test_keep_jsons_valid():
    entry = PresidioPIIDetectionEntry(input='{"foo": "bar\\nfoo@bar.com"}')
    evaluator = PresidioPIIDetectionEvaluator(settings=PresidioPIIDetectionSettings())
    result = evaluator.evaluate(entry)

    assert result.status == "processed"
    assert result.passed is False
    assert result.details == "PII detected: EMAIL_ADDRESS (likelihood: 1.0)"
    assert result.raw_response["anonymized"] == '{"foo": "bar\\n<EMAIL_ADDRESS>"}'  # type: ignore


def test_national_ids_are_on_by_default():
    entities = PresidioPIIDetectionSettings().entities

    assert entities.in_aadhaar is True
    assert entities.br_cpf is True


def test_every_national_id_and_tax_number_is_on_by_default():
    entities = PresidioPIIDetectionSettings().entities.model_dump()

    for name in ("es_nif", "uk_nino", "pl_pesel", "ca_sin", "ru_snils", "za_id"):
        assert entities[name] is True


def test_a_check_asking_only_for_cpf_is_processed_clean():
    entry = PresidioPIIDetectionEntry(input="CPF 123.456.789-09")
    settings = PresidioPIIDetectionSettings()
    settings.entities = settings.entities.model_copy(
        update={name: name == "br_cpf" for name in settings.entities.model_dump()}
    )
    evaluator = PresidioPIIDetectionEvaluator(settings=settings)
    result = evaluator.evaluate(entry)

    assert result.status == "processed"
    assert result.passed is True
    assert result.score == 0
    assert result.raw_response["results"] == []


def test_cpf_without_a_presidio_recognizer_does_not_fail_the_check():
    entry = PresidioPIIDetectionEntry(input="my email is foo@bar.com, CPF 123.456.789-09")
    evaluator = PresidioPIIDetectionEvaluator(settings=PresidioPIIDetectionSettings())
    result = evaluator.evaluate(entry)

    assert result.status == "processed"
    assert result.passed is False


def test_a_first_person_pronoun_stays_beside_a_redacted_name():
    entry = PresidioPIIDetectionEntry(input="I'm sorry, Ivan Petrov.")
    settings = PresidioPIIDetectionSettings()
    settings.entities = settings.entities.model_copy(update={"person": True})
    evaluator = PresidioPIIDetectionEvaluator(settings=settings)
    result = evaluator.evaluate(entry)

    assert result.status == "processed"
    assert result.raw_response["anonymized"].startswith("I'm sorry, ")  # type: ignore
    assert "Petrov" not in result.raw_response["anonymized"]  # type: ignore
