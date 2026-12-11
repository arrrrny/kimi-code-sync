---
'@moonshot-ai/agent-core-v2': patch
---

Automatic context compaction is anchored on the latest assistant usage again, so an oversized pending prompt is bounded by the post-compaction retention path instead of triggering a second compaction.
