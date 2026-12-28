---
'@moonshot-ai/agent-core-v2': patch
---

Tower workers and reviewers now inherit the spawning agent's tool allowlist and disallowed tools, so a caller that restricts its own tools also restricts the agents it spawns.
