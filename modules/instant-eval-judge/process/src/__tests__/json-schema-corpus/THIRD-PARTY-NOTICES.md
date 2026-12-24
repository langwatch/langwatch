# Third-party notices

The real schemas in this corpus were read from, or derived from, public files of these projects at
the commits recorded on each fixture. Nothing but the schemas (a few lines of JSON each) is
copied, and the Python models are not redistributed: the schemas are what Pydantic prints for
them. Each fixture carries its URL, commit, path and licence.

## DeepEval, Apache-2.0

https://github.com/confident-ai/deepeval at 3c4c77eb4f368eb09d3128e54d494625622842d7. The licence
is Apache-2.0 (`LICENSE.md` at that commit; the repository has no NOTICE file). Schemas were
derived from the Pydantic models named on each fixture. The derived JSON is a changed form of
them, produced by running the model through Pydantic.

## Ragas, Apache-2.0

https://github.com/explodinggradients/ragas at 8c63f10d500c44efbf24fdb9e2920de2104c321c,
Copyright 2023 Vibrant Labs. Apache-2.0 (`LICENSE` at that commit; no NOTICE file). Schemas were
derived from the Pydantic output models named on each fixture, as above.

## Scenario, Apache-2.0

https://github.com/langwatch/scenario at 087cf482661b944ed6e0ef8f7070039d986a8a4b (tag
`javascript/v1.8.2`). Apache-2.0 (`LICENSE` at that commit; no NOTICE file). The finish_test tool
parameters are the SDK's, captured for three criteria; the description texts are the SDK's.

## promptfoo, MIT

https://github.com/promptfoo/promptfoo at aa42098f8a669edf8075ca7746f027ad171b7c4a.

> Copyright (c) Promptfoo 2025
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
> associated documentation files (the "Software"), to deal in the Software without restriction,
> including without limitation the rights to use, copy, modify, merge, publish, distribute,
> sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or
> substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
> NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
> NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
> DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## OpenAI Cookbook, MIT

https://github.com/openai/openai-cookbook at 70ddb44b10ae224e8ae03e4c8a046c41957a7462, the
notebook `examples/Structured_Outputs_Intro.ipynb`. These come from that repository, not from the
documentation pages.

> Copyright (c) 2025 OpenAI
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
> associated documentation files (the "Software"), to deal in the Software without restriction,
> including without limitation the rights to use, copy, modify, merge, publish, distribute,
> sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or
> substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
> NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
> NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
> DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
