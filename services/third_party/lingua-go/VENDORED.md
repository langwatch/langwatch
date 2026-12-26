# Vendored: github.com/pemistahl/lingua-go

Copied from v1.4.0, Apache License 2.0 (`LICENSE`). `services/go.mod` replaces the module with this directory. nlpgo uses it for the language detection evaluator (`dev/docs/adr/281-language-detection-runs-in-nlpgo.md`).

Removed:

- the four- and five-letter language models (`fourgrams.pb.bin.zip`, `fivegrams.pb.bin.zip`), which take the copy from 128 MB to 11 MB
- tests, the command line tool and the accuracy reports
- `writer.go`, which writes new language models and test data from a corpus

Changed, all in `detector.go`:

- in `ComputeLanguageConfidenceValues`, high accuracy mode reads letter groups of one to three letters, not one to five
- in `ComputeLanguageConfidenceValues`, in low accuracy mode, a text whose three-letter groups match no language is read once more in high accuracy mode
- `computeExponent` calls `expTaylor`, a local copy of the steps of `ExpTaylor` from `github.com/shopspring/decimal` (MIT License, [`LICENSE-shopspring-decimal`](./LICENSE-shopspring-decimal)). The original keeps its factorials in a package variable that it grows without a lock, in v1.3.1 and in v1.4.0, so two long texts scored at the same time could crash. The copy gives the same digits

Go CI runs no tests in this directory. The tests of these changes are in `services/nlpgo/adapters/languagedetection`.

The upstream README says the language models come from the Wortschatz corpora of the [Leipzig Corpora Collection](https://wortschatz.uni-leipzig.de), Leipzig University. We read that as the corpora offered for download, which are licensed under [CC BY](https://wortschatz.uni-leipzig.de/en/usage). The lingua-go author turned the texts into language models. Citation: D. Goldhahn, T. Eckart, U. Quasthoff: Building Large Monolingual Dictionaries at the Leipzig Corpora Collection: From 100 to 200 Languages. In: Proceedings of the 8th International Conference on Language Resources and Evaluation (LREC 2012).
