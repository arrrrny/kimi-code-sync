---
"@moonshot-ai/klient": patch
---

Fix the `agentProfileService` wire binding in both transports: the service now resolves a composite view over the agent loop and profile services, so session-only model overrides (`setSessionModelOverride`, `getSessionModelOverride`, `getAllSessionModelOverrides`) work and can be cleared with `null`, while `getModel`/`setModel`/`getThinking`/`setThinking` keep routing through the same service name. The wire name now exposes exactly the `agentProfileContract` methods; the loop service's other methods are no longer reachable under it.
