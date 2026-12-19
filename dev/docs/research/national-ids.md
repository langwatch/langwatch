# National ID and tax numbers in default PII redaction

Which national identity, social security and personal tax numbers the native engine
(`packages/redaction`) redacts at the Essential level, and why the others are left out.

Sources: Microsoft Presidio's predefined recognizers, python-stdnum 2.2 and the Wikipedia
"National identification number" article with each country's own page. Every validator was
cross-checked against python-stdnum on 20,000 random candidates per document: none accepts a
number stdnum rejects, except the Italian fiscal code on 29 February when the century is unknown
(two cases). Validators also reject birth dates in the future, which stdnum accepts.

## Rules for inclusion

1. The number names a person, not a company. Company registry and VAT numbers (CNPJ, SIREN,
   SIRET, CIF, KVK, EIN, GSTIN, EU VAT) are business data, not PII.
2. A check digit, or a structure strict enough to play the same role (a valid birth date plus a
   fixed letter set), proves the number. Context words are never needed.
3. The written form rarely collides with everyday numbers. A shape that a phone number, an amount,
   a millisecond timestamp, an AWS account id or an order number fills by chance more often than
   about 1 in 100 is left out, or kept only in a written form people use for the document.

## How it runs

One regex finds spots of six digits joined by at most three separators or capitals
(`/\d(?:[A-Z .\-/(+]{0,3}\d){5}/g`, no nested quantifiers, linear). Each spot widens to its
compound (runs of digits and capitals joined by single separators), which is split into runs.
Each window of runs is reduced to a shape key such as `d6-d4` and looked up in one table; only
the documents written that way run their validator. Text with no digit runs pays for one regex
pass. 13-digit bare numbers that are also a millisecond timestamp from the last three years
need an ID word (CNP, JMBG, EMSO, ID number, national ID) within 40 characters before them.

## Included (42 entities plus the existing Singapore NRIC)

| Region       | Country              | Document                     | Entity                    | Written forms                                     | Check                                          | False-match risk                                           |
| ------------ | -------------------- | ---------------------------- | ------------------------- | ------------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------------- |
| Americas     | Argentina            | CUIT / CUIL                  | AR_CUIT                   | `20-12345678-6`                                   | mod 11                                         | Low: hyphenated 2-8-1 shape only                           |
| Americas     | Brazil               | PIS / PASEP / NIT            | BR_PIS                    | `123.45678.90-1`                                  | mod 11                                         | Low: dotted shape only                                     |
| Americas     | Canada               | Social Insurance Number      | CA_SIN                    | `123-456-782`                                     | Luhn                                           | Low: spaced form dropped (phone numbers)                   |
| Americas     | Chile                | RUT / RUN                    | CL_RUT                    | `12.345.678-5`, `12.345.678-K`                    | mod 11                                         | Low: dotted with check after hyphen                        |
| Americas     | Mexico               | CURP                         | MX_CURP                   | 18 characters                                     | mod 10 over 37 symbols, date, sex, state       | Very low                                                   |
| Americas     | Mexico               | RFC (personal)               | MX_RFC                    | 13 characters                                     | mod 11, date                                   | Very low                                                   |
| Europe       | Spain                | DNI / NIF                    | ES_NIF                    | `12345678Z`, `12345678-Z`                         | mod 23 letter                                  | Very low                                                   |
| Europe       | Spain                | NIE                          | ES_NIE                    | `X1234567L`                                       | mod 23 letter                                  | Very low                                                   |
| Europe       | Portugal             | Citizen Card                 | PT_CC                     | `12345678 9 ZZ4`, compact                         | Luhn over 36 symbols                           | Very low                                                   |
| Europe       | France               | NIR (social security)        | FR_NIR                    | 15 digits, `1 85 05 78 006 084 36`, Corsica 2A/2B | mod 97 key, sex, month                         | Low                                                        |
| Europe       | France               | SPI (tax number)             | FR_NIF                    | `30 23 217 600 053`                               | mod 511                                        | Low: spaced form only, bare 13 digits dropped (timestamps) |
| Europe       | Netherlands          | BSN                          | NL_BSN                    | `1112.22.333`                                     | 11-proof                                       | Low: dotted shape only, bare 9 digits dropped              |
| Europe       | Belgium              | National register number     | BE_NRN                    | 11 digits, `85.07.30-033.28`                      | mod 97, date                                   | Low                                                        |
| Europe       | Poland               | PESEL                        | PL_PESEL                  | 11 digits                                         | weighted mod 10, date                          | Low                                                        |
| Europe       | Poland               | NIP (personal tax)           | PL_NIP                    | `123-456-32-18`, `123-45-67-819`                  | weighted mod 11                                | Low: hyphenated only                                       |
| Europe       | Sweden               | Personnummer                 | SE_PERSONNUMMER           | `811228-9874`, `811228+9874`, `19811228-9874`     | Luhn, date                                     | Low                                                        |
| Europe       | Norway               | Fodselsnummer                | NO_FNR                    | 11 digits, `151086 95088`                         | two mod 11 digits, date                        | Low                                                        |
| Europe       | Finland              | Henkilotunnus                | FI_PERSONAL_IDENTITY_CODE | `131052-308T`, `+`, `A` to `F`, `U` to `Y`        | mod 31 letter, date                            | Very low                                                   |
| Europe       | Iceland              | Kennitala                    | IS_KENNITALA              | `120174-3399`                                     | mod 11, date                                   | Low                                                        |
| Europe       | Estonia, Lithuania   | Personal code                | EE_LT_PERSONAL_CODE       | 11 digits                                         | two-pass mod 11, date                          | Low                                                        |
| Europe       | Latvia               | Personal code                | LV_PERSONAL_CODE          | `161175-19997` (before 2017)                      | mod 11, date                                   | Low                                                        |
| Europe       | Czechia, Slovakia    | Birth number                 | CZ_SK_BIRTH_NUMBER        | `710319/2745`                                     | mod 11, date                                   | Low: slash form only                                       |
| Europe       | Romania              | CNP                          | RO_CNP                    | 13 digits                                         | weighted mod 11, date, county                  | Low, timestamp gate                                        |
| Europe       | Slovenia             | EMSO                         | SI_EMSO                   | 13 digits                                         | mod 11, date, region 50-59                     | Low, timestamp gate                                        |
| Europe       | Serbia               | JMBG                         | RS_JMBG                   | 13 digits                                         | mod 11, date, region 70-99                     | Low, timestamp gate                                        |
| Europe       | Italy                | Codice fiscale               | IT_FISCAL_CODE            | 16 characters, omocodia                           | check letter, date                             | Very low                                                   |
| Europe       | Ireland              | PPS number                   | IE_PPS                    | `1234567T`, `1234567TW`                           | mod 23 letter                                  | Low                                                        |
| Europe       | United Kingdom       | National Insurance number    | UK_NINO                   | `AB123456C`, `AB 12 34 56 C`                      | Prefix and suffix letter sets (no check digit) | Low: strict letters on both ends                           |
| Europe       | Switzerland          | AHV / AVS                    | CH_AHV                    | `756.1234.5678.97`, 13 digits                     | EAN-13, prefix 756                             | Very low                                                   |
| Asia-Pacific | China                | Resident ID                  | CN_RIC                    | 18 characters, `X` check                          | ISO 7064 mod 11-2, date                        | Very low                                                   |
| Asia-Pacific | Hong Kong            | HKID                         | HK_HKID                   | `A123456(3)`, compact                             | mod 11                                         | Low                                                        |
| Asia-Pacific | Taiwan               | National ID                  | TW_NATIONAL_ID            | `A123456789`                                      | weighted mod 10, sex digit                     | Low                                                        |
| Asia-Pacific | Japan                | My Number                    | JP_MY_NUMBER              | `1234 5678 9018`, hyphenated                      | mod 11                                         | Low: grouped forms only                                    |
| Asia-Pacific | South Korea          | Resident registration number | KR_RRN                    | `900101-1234568`                                  | mod 11, date                                   | Low                                                        |
| Asia-Pacific | Malaysia             | MyKad NRIC                   | MY_NRIC                   | `770305-02-1234`                                  | Date and birthplace code (no check digit)      | Low: 6-2-4 hyphen shape only                               |
| Asia-Pacific | Thailand             | National ID                  | TH_TNIN                   | `1-2345-67890-12-1`                               | mod 11                                         | Low: 1-4-5-2-1 shape only                                  |
| Asia-Pacific | Pakistan             | CNIC                         | PK_CNIC                   | `12345-1234567-1`                                 | Province digit, sex digit (no check digit)     | Low: 5-7-1 shape only                                      |
| Asia-Pacific | Sri Lanka            | NIC (old)                    | LK_NIC                    | `851234567V`                                      | Day of year, V/X suffix (no check digit)       | Medium-low: kept for the suffix letter                     |
| Asia-Pacific | Singapore            | NRIC / FIN                   | SG_NRIC_FIN               | `S1234567D`, S T F G series                       | mod 11 letter                                  | Very low (adds a check to the existing context recognizer) |
| Middle East  | Turkey               | TC Kimlik No                 | TR_TCKN                   | 11 digits                                         | two check digits                               | Low                                                        |
| Middle East  | United Arab Emirates | Emirates ID                  | AE_EMIRATES_ID            | `784-1985-1234567-1`, 15 digits                   | Luhn, prefix 784, year                         | Very low                                                   |
| Africa       | South Africa         | ID number                    | ZA_ID                     | 13 digits                                         | Luhn, date, citizenship 0-2                    | Low, timestamp gate                                        |
| Europe/Asia  | Russia               | SNILS                        | RU_SNILS                  | `112-233-445 95`                                  | mod 101                                        | Low: grouped form only                                     |

Already covered before this change: US SSN and ITIN, UK NHS, Australian ABN and TFN, Indian PAN
and Aadhaar, Brazilian CPF. Payment cards (Luhn plus issuer ranges) and IBAN (mod 97) are
covered by `CREDIT_CARD` and `IBAN_CODE`.

## Left out

| Region       | Country                             | Document                          | Why not                                                                              |
| ------------ | ----------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------ |
| Americas     | Brazil                              | CNPJ                              | Company number                                                                       |
| Americas     | Uruguay                             | Cédula de identidad               | Same written form as the Chilean RUT, weak check                                     |
| Americas     | Ecuador                             | Cédula                            | Bare 10 digits, mod 10 check passes 1 in 10 phone numbers                            |
| Americas     | Colombia                            | Cédula                            | No check digit                                                                       |
| Europe       | Latvia                              | Personal code from 2017 (`32...`) | No birth date and no check digit                                                     |
| Americas     | Peru                                | DNI                               | No check digit on the 8 digits people write                                          |
| Americas     | United States                       | EIN                               | Company number                                                                       |
| Europe       | Germany                             | Steuer-ID                         | Bare 11 digits, weak repeat rule plus mod 11                                         |
| Europe       | Germany                             | Personalausweis                   | Machine-readable zone only, rarely written in text                                   |
| Europe       | Denmark                             | CPR                               | Mod 11 dropped by Denmark in 2007, date alone is too weak                            |
| Europe       | Bulgaria                            | EGN                               | Bare 10 digits, collides with phone numbers                                          |
| Europe       | Croatia                             | OIB                               | Bare 11 digits, ISO 7064 passes 1 in 10                                              |
| Europe       | Greece                              | AMKA                              | Bare 11 digits, Luhn passes 1 in 10                                                  |
| Europe       | Hungary                             | Personal ID                       | Bare 11 digits shared with PESEL and others, adds only noise                         |
| Europe       | Luxembourg                          | Matricule                         | No reference implementation to check against                                         |
| Europe       | Bosnia, North Macedonia, Montenegro | JMBG                              | Shared 13-digit form; kept only for Serbia and Slovenia whose region codes narrow it |
| Europe       | France                              | SIREN, SIRET                      | Company numbers                                                                      |
| Europe       | Spain                               | CIF                               | Company number                                                                       |
| Europe       | Netherlands                         | BSN, bare 9 digits                | Collides with phone and order numbers                                                |
| Europe       | Netherlands                         | KVK                               | Company number                                                                       |
| Europe       | Portugal                            | NIF                               | Bare 9 digits, mod 11 passes 1 in 11                                                 |
| Europe       | EU                                  | VAT numbers                       | Company numbers                                                                      |
| Asia-Pacific | India                               | GSTIN                             | Company number                                                                       |
| Asia-Pacific | Indonesia                           | NIK                               | No check digit                                                                       |
| Asia-Pacific | Philippines                         | PhilSys, TIN                      | No check digit                                                                       |
| Asia-Pacific | Vietnam                             | CCCD                              | No check digit                                                                       |
| Asia-Pacific | New Zealand                         | IRD                               | Bare 8 or 9 digits, collides                                                         |
| Asia-Pacific | Kazakhstan                          | IIN                               | Bare 12 digits, collides with AWS account ids                                        |
| Asia-Pacific | Russia                              | INN                               | Bare 10 or 12 digits, collides with AWS account ids and phone numbers                |
| Middle East  | Israel                              | Teudat Zehut                      | Bare 9 digits, Luhn passes 1 in 10                                                   |
| Middle East  | Saudi Arabia                        | National ID                       | Bare 10 digits, Luhn passes 1 in 10                                                  |
| Middle East  | Egypt                               | National ID                       | No check digit                                                                       |
| Africa       | Nigeria                             | NIN                               | No check digit                                                                       |
| Africa       | Kenya                               | National ID                       | No check digit                                                                       |
| Africa       | Ghana                               | Ghana Card                        | Check algorithm not published                                                        |
