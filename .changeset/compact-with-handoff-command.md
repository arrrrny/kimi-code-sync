---
'@moonshot-ai/kimi-code': minor
---

Add the `/compact-with-handoff` slash command: it compacts the context the same way `/compact` does, but first writes a handoff document (session gist, current state, open threads, gotchas, files touched, open questions) and points the post-compaction context at it. Run `/compact-with-handoff [instruction]`; the instruction shapes both the summary and the handoff document. It can be typed mid-turn and runs when the turn settles.
