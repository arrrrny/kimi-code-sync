---
'@moonshot-ai/kimi-code': minor
---

Sessions with the experimental fallback model now switch to the fallback on the first provider server error (5xx) and keep using it for 10 minutes before returning to the primary. Enable with `KIMI_CODE_EXPERIMENTAL_FALLBACK_MODEL` and configure `[fallbackModel]`.
