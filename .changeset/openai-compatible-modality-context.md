---
"@moonshot-ai/kimi-code-account": patch
---

Read the context window from per-modality metadata (`input_modalities[].supported_inputs.max_context_length`) when an OpenAI-compatible `/models` response omits a top-level `context_length`, so gateways that report it only there are no longer recorded at the default context.
