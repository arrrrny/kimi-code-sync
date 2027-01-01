---
'@moonshot-ai/agent-core-v2': patch
---

Restore the default swarm launch ramp to an initial burst bounded by the concurrency limit, instead of waiting for the first token; the first-token warm-up ramp is now opt-in rather than the default.