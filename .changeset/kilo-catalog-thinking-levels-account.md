---
"@moonshot-ai/kimi-code-account": patch
---

OpenAI-compatible model aliases now carry thinking levels (supported efforts, off effort, default effort) derived from each model's reasoning options in the models.dev catalog, resolved strictly per provider so a model never inherits another provider's levels; an operator's existing default effort is preserved.
