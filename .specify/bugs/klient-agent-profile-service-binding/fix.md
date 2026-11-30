# Bug Fix: Session-only model overrides resolve through a composite `agentProfileService` view

- **Slug**: klient-agent-profile-service-binding
- **Fixed**: 2026-11-30
- **Assessment**: ./assessment.md
- **Status**: applied
- **Branch**: fix/klient-agent-profile-service-binding
- **Revision**: uncommitted

## Summary

The memory dispatcher bound the wire name `agentProfileService` to
`IAgentLoopService`, which does not expose the session-override trio, so every
TUI session-only model choice failed with `method not found:
agentProfileService.setSessionModelOverride`. The dispatcher now builds a
composite view over both `IAgentLoopService` and `IAgentProfileService`, and
the `setSessionModelOverride` contract accepts the `null` clear signal the
facade already sends.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `packages/klient/src/transports/memory/dispatcher.ts` | modified | New `agentProfileServiceView()` resolving both services; routed in `resolveService` ahead of the token fallback. Maps wire `null` → `undefined` for the engine's clear signal. |
| `packages/klient/src/transports/memory/serviceRegistry.ts` | modified | Removed the incorrect `agentProfileService: IAgentLoopService` entry. |
| `packages/klient/src/contract/agent/services.ts` | modified | `setSessionModelOverride` input widened to `z.string().nullable()`; `getSessionModelOverride` output changed to `maybe(z.string())` so an undefined engine read survives output validation. |
| `packages/klient/test/helpers/conformance.ts` | added test | `agentProfileService routes session model overrides and the model/thinking setters`. |
| `.changeset/klient-agent-profile-service-binding.md` | added | `@moonshot-ai/klient` patch. |
| `.changeset/klient-agent-profile-service-binding-cli.md` | added | `@moonshot-ai/kimi-code` patch (user-perceivable in the terminal). |

## Diff Highlights

```ts
function agentProfileServiceView(agent: IAgentScopeHandle): Record<string, unknown> {
  const loop = agent.accessor.get(IAgentLoopService);
  const profile = agent.accessor.get(IAgentProfileService);
  return {
    getModel: () => loop.getModel(),
    setModel: (model: string) => loop.setModel(model),
    setThinking: (level: string) => {
      loop.setThinking(level);
    },
    getEffectiveThinkingLevel: () => loop.getEffectiveThinkingLevel(),
    setSessionModelOverride: (kind: string, alias: string | null) => {
      profile.setSessionModelOverride(
        kind as Parameters<IAgentProfileService['setSessionModelOverride']>[0],
        alias ?? undefined,
      );
    },
    getSessionModelOverride: (kind: string) =>
      profile.getSessionModelOverride(
        kind as Parameters<IAgentProfileService['setSessionModelOverride']>[0],
      ),
    getAllSessionModelOverrides: () => profile.getAllSessionModelOverrides(),
  };
}
```

Why the composite is required rather than a token swap:
`IAgentLoopService.setModel` delegates to the loop's profile adapter
(`packages/agent-core-v2/src/agent/loop/profileAdapter.ts:190`), which is the
persisting setter and already reads through `IAgentProfileService`; the profile
service's own `resolveModel` only resolves a catalog record. The loop therefore
owns `setModel`/`setThinking`/reads, while the profile service owns the
session-override trio.

## Tests Added or Updated

- `packages/klient/test/helpers/conformance.ts` —
  `agentProfileService routes session model overrides and the model/thinking setters`
  pins, on every transport: an initially empty override; set → read for
  `compaction`; a second kind reflected in `getAllSessionModelOverrides`; clear
  via `null` removing the key; an all-cleared record; and
  `setThinking`/`getThinking` plus `getModel` still routing, so the composite
  cannot regress to a single-service binding. `setModel` is intentionally not
  asserted because a bare conformance engine need not have a configured model
  (the engine's `modelCatalog.get` throws for an unknown alias).

## Local Verification

- `pnpm --filter @moonshot-ai/klient typecheck` → pass (package + examples project).
- `pnpm exec tsc -p packages/klient/tsconfig.json --noEmit` after the contract
  follow-ups → exit 0.
- `pnpm --filter @moonshot-ai/klient test` → 149 passed, 11 skipped, 3 failed.
  The two `agentProfileService` failures were the *old* `undefined → null`
  mapping (assertion expected `undefined`, received `null`); the view and the
  output contract were corrected afterwards. The remaining failure is a
  pre-existing 15s timeout in
  `returns the same busy error on every transport when a prompt opts out of
  queueing` (ipc transport only) on code this change does not touch.

## Deviations from Assessment

- The assessment proposed removing `maybe`-free `z.string().nullable()` for the
  input and mapping `undefined → null` on the `getSessionModelOverride` output.
  The output mapping turned out to be wrong: the facade declares
  `Promise<string | undefined>` and `z.string().nullable()` does not accept
  `undefined`, so the output schema is `maybe(z.string())` and no view-side
  mapping is applied. The input stays `z.string().nullable()` as proposed.

## Follow-ups

- The pre-existing ipc-only busy-error timeout is unrelated to this fix and
  should be tracked separately.
