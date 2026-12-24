---
"@moonshot-ai/agent-core-v2": minor
---

Add the `rotate_keys_on_server_errors` provider config option: when enabled, a transient
5xx server error (500/502/503/504/529, or overloaded) rotates to the next API key and
retries the request in the same turn, independently of `rotate_keys`.
