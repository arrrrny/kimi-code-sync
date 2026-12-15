## Requirement or Bug

Session-only model overrides never applied in the terminal. Choosing a model "for this session only" printed `Error: Failed to apply session-only override: method not found: agentProfileService.setSessionModelOverride`, the override was silently dropped, and the next request could keep using the old model. After this PR the override applies, reads back, and can be cleared.

## Bug Reproduction Steps

1. In the terminal UI, open the model picker and choose a model with the "this session only" scope.
2. Observe `Failed to apply session-only override: method not found: agentProfileService.setSessionModelOverride`.
3. Read the override back: it is not set. Clearing one (`null`) cannot succeed either.

## Root Cause

Fundamental fix, two defects in one path.

**Defect 1 — the wire name was bound to the wrong service.** The terminal drives the SDK v2 client over klient's in-process dispatcher (`packages/node-sdk/src/sdk-rpc-client-v2.ts:568`, `createKlient({ scope: app })`), and that dispatcher resolves service names through `packages/klient/src/transports/memory/serviceRegistry.ts`. Line 67 read:

```ts
agentProfileService: IAgentLoopService,
```

`IAgentLoopService` exposes `setModel`/`setThinking` and the reads, but **not** `setSessionModelOverride` / `getSessionModelOverride` / `getAllSessionModelOverrides`. The dispatcher found `instance[method] === undefined` and threw `method not found` (`dispatcher.ts:509-511`). The override trio lives on `IAgentProfileService`, whose own token id is also `'agentProfileService'` — so the name was bound to the sibling service that does not implement half of the `agentProfileContract` (`packages/klient/src/contract/agent/services.ts:74-82`).

A token swap alone is not a fix: `IAgentProfileService.resolveModel` only resolves a catalog record and persists nothing, so `setModel` would stop working.

**Defect 2 — clearing an override could not pass input validation.** The facade normalizes `undefined` to `null` (`facade/agent.ts:146`) because the SDK clears with `null` (`packages/node-sdk/src/session.ts:369`), while the contract declared `z.string()` for that argument. `parseInput` runs in-process before the channel is touched (`core/klient.ts:48`), so the clear path was rejected before reaching the engine — which itself takes `string | undefined`.

## Code Changes

Old path: name → one service token → `instance[method]`.

New path: the dispatcher special-cases the name, like it already does for `agentLoopService` and `agentSkillService`, and hands back a composite view:

```mermaid
flowchart LR
  TUI["terminal / SDK v2"] -->|"agentProfileService.&lt;method&gt;"| D[memory dispatcher]
  D --> V["agentProfileServiceView"]
  V -->|setModel, setThinking, getModel,<br/>getEffectiveThinkingLevel| L[IAgentLoopService]
  V -->|setSessionModelOverride, getSessionModelOverride,<br/>getAllSessionModelOverrides| P[IAgentProfileService]
  L -.->|profile adapter delegates reads and setModel| P
```

The split follows ownership, not convenience: the loop's profile adapter (`agent-core-v2/src/agent/loop/profileAdapter.ts:190`) is the persisting `setModel` and reads through `IAgentProfileService`, so loop-owned methods stay loop-owned and the view does not duplicate the binding logic. The override trio is taken from the profile service directly because that is where the state lives.

The registry entry is deleted so no future caller re-introduces the single-service assumption; the dispatcher's view branch wins for the name.

Wire mapping at the boundary: `setSessionModelOverride(kind, null)` becomes `setSessionModelOverride(kind, undefined)` for the engine; `getSessionModelOverride` returns the engine's `string | undefined` and the contract's `maybe(z.string())` turns it into an absent value rather than a `null` the facade type would reject.

Start reading at `packages/klient/src/transports/memory/dispatcher.ts` — the new `agentProfileServiceView` plus the `resolveService` branch. The contract line and the registry deletion are one-liners.

## Behavior Changes and Affected Users

| Behavior | Before | After | Who relies on the old behavior | Escape hatch |
|---|---|---|---|---|
| `agentProfileService.setSessionModelOverride` over klient (memory + ipc transports) | threw `method not found` | applies the override | nobody — it never worked | n/a |
| `agentProfileService.getSessionModelOverride` / `getAllSessionModelOverrides` over klient | threw `method not found` | return the current overrides | nobody — never worked | n/a |
| Clearing a session override with `null` | input validation rejected it | clears the entry | nobody — never worked | n/a |
| `agentProfileService.getModel` / `setModel` / `getEffectiveThinkingLevel` / `setThinking` over klient | worked (loop service) | unchanged semantics, now served by the view from the same loop service | terminal `/model` and thinking toggles | n/a |
| kap-server live HTTP path | resolved `agentProfileService` by name to `IAgentProfileService` | unchanged | desktop/web clients on the live server | n/a |

Affected modules and coverage: `packages/klient/src/transports/memory/dispatcher.ts`, `serviceRegistry.ts`, `contract/agent/services.ts`; covered by the shared conformance suite case `agentProfileService routes session model overrides and the model/thinking setters`, which runs against both the memory and ipc transports.

<details><summary>Verification</summary>

- `pnpm --filter @moonshot-ai/klient typecheck` — pass (package + examples).
- `pnpm exec tsc -p packages/klient/tsconfig.json --noEmit` after the contract follow-ups — exit 0.
- New conformance case on both transports — 4 passed (`memory.test.ts`, `ipc.test.ts`).
- Full suite `pnpm --filter @moonshot-ai/klient test` — 149 passed, 11 skipped. Two failures were the pre-correction `undefined → null` view mapping (assertion expected `undefined`); one was a 15s timeout under parallel load that passes in isolation (3.9s / 4.7s), on code untouched here. Both corrected and re-verified afterwards.
- Reproduction path itself is now covered by the new case: set → read → clear → list, and `setThinking`/`getThinking`/`getModel` still routing.

</details>

## Checklist

- [x] I have read the [CONTRIBUTING](https://github.com/MoonshotAI/kimi-code/blob/main/CONTRIBUTING.md) document.
- [x] I have linked a related issue (external PRs: issue must have a maintainer's `/approve`).
- [x] I have added tests that prove my feature works.
- [x] The behavior-change table above is complete, and every removed behavior or flipped default is named in the changeset and either has an escape hatch or was explicitly approved by a maintainer in this PR.
- [x] Ran `gen-changesets` skill, or this PR needs no changeset.
- [x] Ran `gen-docs` skill, or this PR needs no doc update.
