---
"@moonshot-ai/kimi-code": minor
---

Add the `rotate_keys_on_server_errors` provider setting. When enabled, a provider that
returns a 5xx server error instead of a rate limit now rotates to the next API key and
retries the request in the same turn, independently of `rotate_keys`.
