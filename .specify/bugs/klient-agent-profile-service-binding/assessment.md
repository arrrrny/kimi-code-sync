# Bug Assessment: Session-only model overrides fail with `method not found: agentProfileService.setSessionModelOverride`

- **Slug**: klient-agent-profile-service-binding
- **Created**: 2026-11-30
- **Source**: pasted terminal transcript
- **Verdict**: valid
- **Severity**: medium (a documented TUI action always fails; no data loss)

## Report (verbatim or summarized)

The TUI intermittently prints, after applying a session-only model choice:

```
Refreshed 1 provider catalog.
   Error: Failed to apply session-only override: method not found: agentProfileService.setSessionModelOverride

  ✓ Refreshed 2 provider catalogs.
   Refreshed 2 provider catalogs.
   Error: Failed to save fallback model: [ ... "path": ["cli"], "message": "Invalid input: expected boolean, received object" ... ]
   Switched to LiquidAI: LFM3-1.7B (free) with thinking on for this session only.
```

Only the first error belongs to this bug. The second (`expected boolean` under
`["cli"]`/`["desktop"]`) is a stale-process/version-skew artifact of the moved
`[experimental]` config buckets and is fixed by restarting long-lived `kimi`
processes — no code change here.

## Symptom

Choosing "this session only" for a model in the TUI reports failure and the
override never lands:

```
Error: Failed to apply session-only override: method not found: agentProfileService.setSessionModelOverride
```

The user then sees the model switch reported as applied "for this session only"
while the override was in fact rejected, so the next request may use the old
model.

## Reproduction

1. In the terminal UI, open the model picker and pick a model with the
   "this session only" scope (`/model` → session-scoped choice).
2. Observe `Failed to apply session-only override: method not found:
   agentProfileService.setSessionModelOverride` in the transcript.
3. `-` any subsequent read of the override (`getSessionModelOverride`) returns
   nothing; clearing an override (`setSessionModelOverride(kind, null)`) also
   cannot succeed.

## Suspected Code Paths

Verified chain (all paths confirmed by reading the code):

- `apps/kimi-code/src/tui/commands/config.ts:776` — `await
  session.setSessionModelOverride(kind, alias)`; the error text at `:778` is
  `Failed to apply session-only override: ${formatErrorMessage}`.
- `packages/node-sdk/src/session.ts:369-371` →
  `packages/node-sdk/src/sdk-rpc-client-v2.ts:2222-2225` — forwards to the klient
  facade.
- `packages/klient/src/core/facade/agent.ts:145-150` — all five profile methods
  call `agentProfileService.*`; `setSessionModelOverride` sends `alias ?? null`.
- `packages/klient/src/transports/memory/serviceRegistry.ts:67` — **the bug**:
  ```ts
  agentProfileService: IAgentLoopService,
  ```
  `IAgentLoopService` (`packages/agent-core-v2/src/agent/loop/loop.ts`) declares
  `setModel` (:285), `setThinking` (:287), but **not** the session-override trio.
  Resolution lands on a loop-service instance whose `[method]` is `undefined`,
  and the dispatcher throws `method not found: …` at
  `packages/klient/src/transports/memory/dispatcher.ts:509-511`.
- The trio lives on `IAgentProfileService`
  (`packages/agent-core-v2/src/agent/profile/profile.ts:189-191`), whose token id
  is also `'agentProfileService'` (`:211`), implemented by
  `AgentProfileService` (`profileService.ts:138`) — which does **not** declare
  `setThinking` (the loop owns it) and whose `setModel` is `resolveModel`
  returning a `ProfileSetModelResult`, not a persisting setter.
- `packages/klient/src/contract/agent/services.ts:74-82` — `agentProfileContract`
  requires **all seven** methods; a wholesale token swap would turn
  `setModel`/`setThinking` into `method not found`.
- `packages/klient/src/core/klient.ts:48` + `core/validation.ts:23-33` — every
  facade call validates its **input** against the contract schema before the
  channel is touched, so a schema mismatch fails in-process (no transport call).
- `packages/klient/src/contract/agent/services.ts:79` — the `setSessionModelOverride`
  input is `z.tuple([sessionModelOverrideKindSchema, z.string()])`, but the
  facade sends `null` to clear and `IAgentProfileService.setSessionModelOverride`
  takes `alias: string | undefined`. Clearing therefore fails schema validation
  even after the binding is fixed.
- Path selection: the TUI runs the SDK v2 client over the **memory** transport
  (`packages/node-sdk/src/sdk-rpc-client-v2.ts:568` — `createKlient({ scope:
  app })`), and the ipc transport shares `createMemoryDispatcher`
  (`packages/klient/src/transports/ipc/host.ts:42`), so one dispatcher fix
  covers both transports.
- The live-server path is not affected in the same way: kap-server resolves the
  service id by name (`packages/kap-server/src/transport/channelRegistry.ts:47-57`,
  `resolveAnyScopedServiceId`) and the engine decorator id `'agentProfileService'`
  belongs to `IAgentProfileService`.

## Root Cause Hypothesis

**Confidence: high.** Two defects in the same path.

**Defect 1 — wrong service token.** `serviceRegistry.ts:67` binds the wire name
`agentProfileService` to `IAgentLoopService`. The contract behind that wire name
is a composite: four methods the loop implements and three the profile service
implements. Binding to either one alone leaves the other half of the contract
unreachable; binding to the loop, as today, makes every session-override call
throw `method not found`.

**Defect 2 — clearing an override cannot pass input validation.** The facade
normalizes `undefined` to `null` (`agent.ts:146`), while the contract declares a
non-nullable `z.string()` (`services.ts:79`) and the engine takes
`string | undefined`. A "clear this session override" action is rejected by
`parseInput` before any dispatcher code runs.

## Proposed Remediation

**Preferred (fixes both defects, minimal surface):**

1. **Add a composite view in the memory dispatcher.**
   `packages/klient/src/transports/memory/dispatcher.ts`:
   - New `agentProfileServiceView(agent: IAgentScopeHandle)` beside
     `agentLoopServiceView` (:239). Resolve `IAgentProfileService` and
     `IAgentLoopService` from `agent.accessor` and expose exactly the seven
     contract methods:
     - loop: `setModel` (awaited `ProfileSetModelResult`), `setThinking`;
     - profile: `getModel`, `getEffectiveThinkingLevel`,
       `getSessionModelOverride` (map `undefined → null`),
       `getAllSessionModelOverrides`, and
       `setSessionModelOverride(kind, alias ?? undefined)` (map wire `null` to
       the engine's clear signal).
   - Route it in `resolveService` beside the `agentLoopService` branch
     (:388-393), requiring agent scope like the neighbours.
2. **Make the registry honest.** `serviceRegistry.ts`: remove the bogus
   `agentProfileService: IAgentLoopService` entry (the dispatcher's view branch
   wins for that name now), or point it at `IAgentProfileService`; prefer
   removal so no future caller re-introduces the single-service assumption.
3. **Widen the clear signal in the contract.**
   `packages/klient/src/contract/agent/services.ts:79`:
   `z.string()` → `z.string().nullable()`. The facade already sends `null`; the
   view converts it to `undefined` for the engine.
4. **Leave kap-server alone.** Its name-based resolution already finds
   `IAgentProfileService`; no composite view is needed there for this contract.

**Files likely to change:**
- `packages/klient/src/transports/memory/dispatcher.ts`
- `packages/klient/src/transports/memory/serviceRegistry.ts`
- `packages/klient/src/contract/agent/services.ts`
- `packages/klient/test/helpers/conformance.ts` (shared suite, both transports)

**Tests to add or update (shared conformance suite so every transport is
pinned):**
- `setSessionModelOverride(kind, alias)` then `getSessionModelOverride(kind)`
  returns the alias.
- Clearing with `null` removes it (`getSessionModelOverride → null`, and
  `getAllSessionModelOverrides` no longer carries the key).
- `getAllSessionModelOverrides` reflects multiple kinds and round-trips as a
  string record.
- Non-regression: `setModel`/`setThinking` still route through the same
  `agentProfileService` name and succeed, so the composite cannot drift back to
  a single-service binding.
- Keep the existing facade routing test
  (`packages/klient/test/facade.test.ts:263-287`) green — it pins the wire
  shape, not the dispatcher.

## Risks & Considerations

- **Duplicate method names.** Both services expose `getModel`; the view must
  take it from exactly one owner (the profile service is the override-aware
  reader the TUI expects) so reads reflect overrides.
- **Null handling on both sides.** The view must map `null → undefined` on the
  way in and `undefined → null` on the way out, or the contract's nullable
  output will reject a cleared read.
- **Contract-parity assertions.** `test/contract-parity.ts` pins the schemas to
  engine types at compile time; widening the input to `.nullable()` must keep
  tsc green.
- **Other transports.** ipc shares the dispatcher, so behaviour stays identical;
  the conformance suite runs the new case against both.
- **Scope errors.** The view must live behind the same agent-scope guard as
  `agentLoopService` so a session/core-scoped call still reports the existing
  `service not available in <kind> scope` error instead of `undefined.get`.

## Open Questions

- None blocking. Whether `IAgentProfileService` or `IAgentLoopService` should
  own `getModel` is decided by behaviour: the profile service returns the
  binding-aware alias, matching what `getThinking`/`setThinking` consumers
  already expect.
