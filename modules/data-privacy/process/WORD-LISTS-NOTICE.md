# Word lists and weights

Strict finds names and places in the process from the generated files below. Each one is built from public data. No customer data is in them.

| File in `src/rules/`            | What it holds                                                                              | Built from                                                    |
| ------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| `pii-ordinary-names.rules.ts`   | Ordinary words that are also a first name or surname                                       | OpenTaal, SCOWL, Wikidata                                     |
| `pii-name-words.generated.ts`   | How often a word is a first name, surname, place or ordinary word, and the names of places | Wikidata, Tatoeba                                             |
| `pii-name-weights.generated.ts` | How much each clue around a word counts for a person or a place                            | Nemotron-PII, PII Masking OpenPII 1M, Hermes Function Calling |

The word lists hold single words and place names, and counts of them. The weights hold short clues, such as the word before a name, and numbers. None of the files holds a sentence of the data it was built from. All of them are modified versions of their sources.

## How the generated files were made

The two `*.generated.ts` files were built once, on 27 December 2026, from the data as published that day. The scripts and the downloaded data are not in this repository.

- `pii-name-words.generated.ts`: each word of a Wikidata first name, surname or place gets five digits. The first three grow with the number of people who bear the name or live there. The last two come from counts of Tatoeba sentences: how often the word is written in small letters, and how often with a capital in the middle of a sentence. Words with the same digits share one line. The lines are packed with brotli and written as base64.
- `pii-name-weights.generated.ts`: a logistic regression over the clues around each word, fitted on a part of the labelled texts of the three data sets below, and rounded. The rest was kept to measure it.

To change one word, unpack the list as `pii-name-words.rules.ts` does, edit its line and pack it again.

## Wikidata

Names and places come from Wikidata, https://www.wikidata.org, which is in the public domain (CC0).

## Tatoeba

How often a word is used comes from the sentences of Tatoeba, https://tatoeba.org, by its contributors, under CC BY 2.0 FR (https://creativecommons.org/licenses/by/2.0/fr/). Only counts of words are kept.

## Nemotron-PII

https://huggingface.co/datasets/nvidia/Nemotron-PII, by NVIDIA Corporation, under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/).

## PII Masking OpenPII 1M

https://huggingface.co/datasets/ai4privacy/pii-masking-openpii-1m, by Ai4Privacy / Ai Suisse SA, under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). A sample of about 50,000 texts was used.

## Hermes Function Calling

https://huggingface.co/datasets/NousResearch/hermes-function-calling-v1, by Nous Research, under Apache 2.0 (https://www.apache.org/licenses/LICENSE-2.0).

## OpenTaal

Nederlandse woordenlijst, https://github.com/OpenTaal/opentaal-wordlist, under CC BY 3.0 (https://creativecommons.org/licenses/by/3.0/).

- Copyright 2020 OpenTaal (Simon Brouwer, Sander van Geloven)
- Copyright 2006 - 2011 OpenTaal (Ruud Baars, Simon Brouwer)
- Copyright 2001 - 2005 Simon Brouwer and others
- Copyright 1996 Nederlandstalige TeX Gebruikersgroep

## SCOWL

Spell Checker Oriented Word Lists, sizes 10 to 50, http://wordlist.aspell.net.

The collective work is Copyright 2000-2016 by Kevin Atkinson.

Permission to use, copy, modify, distribute and sell these word lists, the associated scripts, the output created from the scripts, and its documentation for any purpose is hereby granted without fee, provided that the above copyright notice appears in all copies and that both that copyright notice and this permission notice appear in supporting documentation. Kevin Atkinson makes no representations about the suitability of this array for any purpose. It is provided "as is" without express or implied warranty.
