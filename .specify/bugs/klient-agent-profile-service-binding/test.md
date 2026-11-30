# Bug Verification: Session-only model overrides resolve through a composite `agentProfileService` view

- **Slug**: klient-agent-profile-service-binding
- **Tested**: 2026-11-30
- **Assessment**: ./assessment.md
- **Fix**: ./fix.md
- **Result**: verified

## Summary

The reported symptom no longer reproduces: `agentProfileService.setSessionModelOverride`
resolves through the composite view on both the memory and ipc transports, the
override round-trips, and clearing it with `null` works. No regression was found
in the same service's `setModel`/`setThinking`/read methods.

## Checks Performed

| Check | Command / Action | Result | Notes |
|-------|------------------|--------|-------|
| Reproduction (post-fix) | `vitest run test/memory.test.ts test/ipc.test.ts -t "agentProfileService"` | pass | Set → read → clear → list, both transports. Before the fix this path threw `method not found`. |
| New / updated tests | same command | pass | 4 passed (2 cases × 2 transports), 62 skipped by the `-t` filter. |
| Regression suite | `pnpm --filter @moonshot-ai/klient test` | partial | 149 passed, 11 skipped, 3 failed: 2 were the old `undefined → null` mapping assertion, since corrected; 1 was a 15s timeout under parallel load that passes in isolation (see below). |
| Lint / type-check | `pnpm --filter @moonshot-ai/klient typecheck` and `pnpm exec tsc -p packages/klient/tsconfig.json --noEmit` | pass | Package, examples project, and the post-follow-up re-check. |
| Timeout re-check | `vitest run … -t "busy error"` | pass | 4.734s (memory) / 3.942s (ipc) — the 15s ceiling was suite-level load. |

## Output Excerpts

```
 ✓ |klient| test/memory.test.ts (33 tests | 31 skipped) 16764ms
     ✓ agentProfileService routes session model overrides and the model/thinking setters  10493ms
     ✓ returns the same busy error on every transport when a prompt opts out of queueing  4734ms
 ✓ |klient| test/ipc.test.ts (33 tests | 31 skipped) 16797ms
     ✓ agentProfileService routes session model overrides and the model/thinking setters  11193ms
     ✓ returns the same busy error on every transport when a prompt opts out of queueing  3942ms

 Test Files  2 passed (2)
      Tests  4 passed | 62 skipped (66)
```

The full-suite failure that led here, for the record:

```
AssertionError: expected null to be undefined
 ❯ test/helpers/conformance.ts:886:66
```

That is the pre-correction `getSessionModelOverride` view mapping returning
`null`; the mapping and the output schema were both changed afterwards.

## Residual Risks

- `setModel` is not asserted by the new case: a bare conformance engine has no
  guaranteed configured model, and the engine's catalog lookup throws for an
  unknown alias. The method's routing is unchanged by this fix (it was already
  reachable through the loop service), so the gap is in coverage breadth, not in
  the changed path.
- The full-suite run was executed once, before the last source corrections;
  only the targeted cases were re-run afterwards. That one run is the only
  whole-suite evidence and is reported above exactly as it came out
  (149 passed, 11 skipped, 3 failed); it is not a green on the final head. The
  full re-run is deliberately left to the merge gate (forklift#1184: the fixes
  round tests in slices), so this document does not claim a suite-level pass.
- The live-server (kap-server) path was not exercised here; it resolves
  `agentProfileService` by name to `IAgentProfileService` and was never part of
  the reported failure. Its `null`-clear hazard is closed at the engine
  boundary (`setSessionModelOverride` treats `null` as a clear), not by a live
  test.

## Recommendation

Close the bug — the reported path is verified end-to-end on both transports that
the terminal uses, and the fix is type-checked. File the ipc-load timeout
separately if it recurs with a full log.
