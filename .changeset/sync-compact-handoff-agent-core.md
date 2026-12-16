---
'@moonshot-ai/agent-core-v2': patch
---

Scheduled manual compaction accepts the handoff option, so a compaction queued mid-turn still writes its handoff document before replacing the history.
