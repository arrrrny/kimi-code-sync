---
"@moonshot-ai/kimi-code": minor
---

Add `kimi provider add-compatible <name> --base-url <url> --api-key <token>` and an "OpenAI-compatible endpoint" option in `/provider`, which register a provider from a base URL and Bearer token alone. Models are discovered from `<base-url>/models`, so no custom registry (`api.json`) is required.
