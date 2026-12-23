---
"@moonshot-ai/kimi-code": minor
---

Add provider-level request throttling. Set `throttle_multiplier` under `[providers.<name>]` to lengthen the wait before a rate-limit (`429`) retry, and `request_delay_in_ms` to pause before every request sent to that provider.
