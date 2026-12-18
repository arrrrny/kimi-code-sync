---
"@moonshot-ai/agent-core-v2": minor
"@moonshot-ai/klient": minor
"@moonshot-ai/acp-server": minor
---

Expose an on-demand API key rotation through the agent facade and a new /rotate ACP builtin command, reusing the automatic rotator's next-key selection and per-provider serialization so a manual rotation and the 429 recovery never disagree.