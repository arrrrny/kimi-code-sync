---
'@moonshot-ai/agent-core-v2': minor
---

`IAgentFullCompactionService.begin` accepts `withHandoff`, so a manual compaction can run the same handoff-document step the automatic path runs (same template, document store, pointer footer, and graceful degradation) regardless of the `compaction-handoff` flag, and the post-handoff history re-check now covers those manual compactions too.
