---
'@moonshot-ai/agent-core-v2': patch
---

Provider endpoints that rotate keys or fall back to a reserve endpoint now resolve credentials through the provider's configured registry, so a provider backed by a custom registry no longer fails with a missing-registry configuration error.
