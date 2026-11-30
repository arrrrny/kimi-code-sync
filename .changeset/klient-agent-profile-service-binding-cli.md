---
"@moonshot-ai/kimi-code": patch
---

Session-only model overrides now apply from the terminal instead of failing with `Failed to apply session-only override`. The squeeze (`compaction`, `compactionSecondary`) and secondary-subagent (`secondary`) kinds take effect immediately; the `visual`, `fallback`, `fallbackSecondary` and `substitute` kinds are accepted and stored for this session, but their resolvers do not read them yet, so choosing one still leaves that model unchanged.
