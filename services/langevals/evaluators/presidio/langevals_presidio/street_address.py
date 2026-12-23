"""A street address Presidio's own recognisers miss.

Presidio finds a city or a country as a LOCATION but not "1847 Juniper Hollow
Road". This recogniser reads a house number, one to four capitalised words and
a street word as a LOCATION. It is case sensitive on purpose: "3 times on the
road" is not an address.
"""

import re

from presidio_analyzer import Pattern, PatternRecognizer

STREET_WORDS = (
    "Street|St|Road|Rd|Avenue|Ave|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Way|"
    "Place|Pl|Terrace|Square|Highway|Hwy|Crescent|Close|Parkway|Pkwy"
)

STREET_ADDRESS = Pattern(
    name="street_address",
    regex=rf"\b\d{{1,6}}[ \t]+(?:[A-Z][\w'.-]*[ \t]+){{1,4}}(?:{STREET_WORDS})\b",
    score=0.6,
)


def street_address_recognizer() -> PatternRecognizer:
    return PatternRecognizer(
        supported_entity="LOCATION",
        patterns=[STREET_ADDRESS],
        name="StreetAddressRecognizer",
        supported_language="en",
        global_regex_flags=re.DOTALL | re.MULTILINE,
    )
