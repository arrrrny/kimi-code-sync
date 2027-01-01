---
'@moonshot-ai/agent-core-v2': patch
---

Provider refresh no longer reports an openai-compatible or managed Kimi Code provider as changed when the refreshed model aliases are semantically equal but reordered. `providerModelsEqual` now compares key-order-insensitively (`sorted` snapshot) on the catalog and auth refresh paths, so a curated `maxContextSize` is preserved and the provider is reported `unchanged` when the live endpoint adds no new information. Previously the key-order-sensitive snapshot made these refreshes churn the config with `added: 0, removed: 0`.