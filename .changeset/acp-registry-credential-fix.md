---
'@moonshot-ai/agent-core-v2': patch
---

Fix ACP sessions that fail to start a turn with a `config.invalid` error when the active model's credential is supplied by a provider registry — the registry credential is now resolved when the model request is built, so registry-backed providers prompt correctly.