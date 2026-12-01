---
'@moonshot-ai/kap-server': patch
---

The `POST /sessions/{id}:compact` body accepts an optional `withHandoff` boolean that makes the compaction write a handoff document first.
