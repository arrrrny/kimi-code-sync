---
"@moonshot-ai/kimi-code-account": patch
---

Fix thinking-level persistence for OpenAI-compatible model aliases so an operator's existing off-effort and default-effort are preserved when the catalog provides different values, and a catalog entry that lists effort levels without an off-effort no longer produces a partial thinking configuration the core rejects once thinking is disabled.