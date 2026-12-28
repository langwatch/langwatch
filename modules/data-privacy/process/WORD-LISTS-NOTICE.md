# Word lists and weights

Strict finds names, places and named numbers in the process from the files below. Each one is built from public data or written by hand. No customer data is in them.

## Lists built from public data

| File in `src/rules/`            | What it holds                                                                              | Built from                                                    |
| ------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| `pii-ordinary-names.rules.ts`   | Ordinary words that are also a first name or surname                                       | OpenTaal, SCOWL, Wikidata                                     |
| `pii-name-words.generated.ts`   | How often a word is a first name, surname, place or ordinary word, and the names of places | Wikidata, Tatoeba                                             |
| `pii-name-weights.generated.ts` | How much each clue around a word counts for a person or a place                            | Nemotron-PII, PII Masking OpenPII 1M, Hermes Function Calling |

The word lists hold single words and place names, and counts of them. The weights hold short clues, such as the word before a name, and numbers. None of the files holds a sentence of the data it was built from. All of them are modified versions of their sources.

## Lists written by hand

| File                                                       | What it holds                                                                     |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `src/rules/pii-name-cue-words.rules.ts`                    | Words beside a name: titles, greetings, "my name is", weekdays, products, streets |
| `src/rules/pii-named-patterns.rules.ts`                    | Words of sign-offs, mail headers, greetings, contact labels, and ordinary words   |
| `src/rules/pii-likely-names.rules.ts`                      | Words that open or join a surname, and words that introduce a name                |
| `src/rules/pii-surname-first.rules.ts`                     | Small words inside surnames, and words that are no surname                        |
| `packages/redaction/src/namedIdWords.ts`                   | What forms and cards call a passport, customer or policy number                   |
| `langevals_presidio/surname_first.py`, `ordinary_words.py` | The same lists as the surname and ordinary words above, for langevals             |

They were written from general knowledge of the languages, as found in any dictionary, grammar or form. National numbers have their public names (BSN, SSN, CPF), bank codes the names of ISO 9362. The author read what the rules missed or hid too much in one half of the public texts below and added or removed single words. The other half was kept to measure. No list and no sentence of those texts is in the files. The letters, numbers and people in the tests are made up.

A list of first names under the GNU FDL (https://github.com/MatthiasWinkelmann/firstname-database) was consulted to decide which first names stay out of the lists. Nothing is copied from it.

The texts: Nemotron-PII, PII Masking OpenPII 1M, Hermes Function Calling and OpenAssistant, and surnames of Wikidata.

News texts of Universal NER were among the texts read while the first version was written. On 27 December 2026 every word was compared with them. A word that stood in no other text was taken out, or kept with a source of its own: 540 words are Wikidata lexemes and 6 are labels of Wikidata items (CC0), 54 stand in Tatoeba sentences (CC BY 2.0 FR), and one is the name of a month. Since then the news texts are used to measure only.

## How the generated files were made

The two `*.generated.ts` files were built once, on 27 December 2026, from the data as published that day. The scripts and the downloaded data are not in this repository.

- `pii-name-words.generated.ts`: each word of a Wikidata first name, surname or place gets five digits. The first three grow with the number of people who bear the name or live there. The last two come from counts of Tatoeba sentences: how often the word is written in small letters, and how often with a capital in the middle of a sentence. Words with the same digits share one line. The lines are packed with brotli and written as base64.
- `pii-name-weights.generated.ts`: a logistic regression over the clues around each word, fitted on a part of the labelled texts of the three data sets below, and rounded. The rest was kept to measure it.

To change one word, unpack the list as `pii-name-words.rules.ts` does, edit its line and pack it again.

## Wikidata

Names and places come from Wikidata, https://www.wikidata.org, which is in the public domain (CC0).

## Tatoeba

How often a word is used comes from the sentences of Tatoeba, https://tatoeba.org, by its contributors, under CC BY 2.0 FR (https://creativecommons.org/licenses/by/2.0/fr/). Only counts of words are kept, and 54 single words of the hand-written lists that were looked up there.

## Nemotron-PII

https://huggingface.co/datasets/nvidia/Nemotron-PII, by NVIDIA Corporation, under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/).

## PII Masking OpenPII 1M

https://huggingface.co/datasets/ai4privacy/pii-masking-openpii-1m, by Ai4Privacy / Ai Suisse SA, under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). A sample of about 50,000 texts was used.

## Hermes Function Calling

https://huggingface.co/datasets/NousResearch/hermes-function-calling-v1, by Nous Research, under Apache 2.0 (https://www.apache.org/licenses/LICENSE-2.0).

## OpenAssistant

https://huggingface.co/datasets/OpenAssistant/oasst2, by the OpenAssistant contributors, under Apache 2.0 (https://www.apache.org/licenses/LICENSE-2.0). Used to measure false alarms in chat texts and to find ordinary words read as names.

## Universal NER

https://www.universalner.org, over Universal Dependencies, by their contributors, under CC BY-SA 3.0 and 4.0. Read while the first version of the hand-written lists was made, and since 27 December 2026 used to measure only. No word in this repository rests on it alone.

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
