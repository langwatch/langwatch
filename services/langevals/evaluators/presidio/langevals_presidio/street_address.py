"""A street address Presidio's own recognisers miss.

Presidio finds a city or a country as a LOCATION but not "1847 Juniper Hollow
Road". This recogniser reads a house number, one to four capitalised words and
a street word as a LOCATION. It is case sensitive on purpose: "3 times on the
road" is not an address.
"""

import re

from presidio_analyzer import Pattern, PatternRecognizer

# Words that only mean a street when a city or postcode follows ("Google Drive",
# "Test Drive", "Way" and "Close" are ordinary product and verb words).
AMBIGUOUS_STREET_WORDS = (
    "Drive|Dr|Way|Place|Pl|Close|Court|Ct|Square|Terrace|Crescent|Lane|Ln|Highway|Hwy"
)
CLEAR_STREET_WORDS = "Street|St|Road|Rd|Avenue|Ave|Boulevard|Blvd|Parkway|Pkwy"

# House number: 1-5 digits and an optional letter, never a year (1900-2099)
# directly after "in".
HOUSE_NUMBER = r"(?:(?<![Ii]n )|(?!(?:19|20)\d{2}\b))\d{1,5}[A-Za-z]?"
NAME_WORD = r"(?:[A-Z][\w'.-]*|\d{1,3}(?:st|nd|rd|th))"
PREFIX = rf"\b{HOUSE_NUMBER}[ \t]+(?:{NAME_WORD}[ \t]+){{1,4}}"

# A clear street word ends the address: end of line, a comma or a full stop, or
# a postcode.
CLEAR_END = r"(?=[ \t]*(?:$|[,;]|\.(?:[ \t]|$)|[ \t]\d{4,5}\b))"
# An ambiguous street word must be followed by a comma and a city, or a postcode.
AMBIGUOUS_END = r"(?=,[ \t]*[A-Z][a-z]|[ \t]+\d{4,5}\b|[ \t]*$)"

STREET_ADDRESS = Pattern(
    name="street_address",
    regex=rf"{PREFIX}(?:{CLEAR_STREET_WORDS}){CLEAR_END}|{PREFIX}(?:{AMBIGUOUS_STREET_WORDS}){AMBIGUOUS_END}",
    score=0.5,
)


def street_address_recognizer() -> PatternRecognizer:
    return PatternRecognizer(
        supported_entity="LOCATION",
        patterns=[STREET_ADDRESS],
        name="StreetAddressRecognizer",
        supported_language="en",
        global_regex_flags=re.DOTALL | re.MULTILINE,
    )
