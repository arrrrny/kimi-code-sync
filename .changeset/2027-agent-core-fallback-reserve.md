---
'@moonshot-ai/agent-core-v2': minor
---

The fallback-model recovery now treats HTTP 5xx status errors and provider-overload errors as server-side provider faults: the first failure switches to the fallback tier instead of spending the same-model retry budget, and the fallback is reserved for ten minutes per request route through the recovery-memory reuse ledger, expiring automatically afterwards.
