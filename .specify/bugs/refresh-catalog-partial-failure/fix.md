# Bug Fix: refresh-catalog stops after one catalog fails and hides the successful ones

- **Slug**: refresh-catalog-partial-failure
- **Fixed**: 2026-12-13
- **Assessment**: ./assessment.md
- **Status**: applied
- **Branch**: fix/refresh-catalog-partial-failure

## Summary

Two defects made `/refresh-catalog` look like a total failure when only one
catalog failed:

1. `refreshProviderCatalog` resolved each provider's credential outside the
   per-provider `try`/`catch`, so a credential conflict or a missing
   `api_key_env` threw out of the loop and aborted every remaining provider.
   Moving the resolution inside the `try` records that provider in `failed`
   and continues with the rest.
2. `handleRefreshCatalogCommand` returned as soon as `failed` was non-empty,
   discarding `changed` from the message. It now reports a mixed summary
   (`Refreshed N provider catalogs; M catalog(s) failed.`) and still shows the
   failure reasons. The failure-only message is kept when nothing was
   refreshed.

## Changes

| File | Change | Notes |
|------|--------|-------|
| `packages/oauth/src/refreshProviderModels.ts` | modified | `resolveProviderApiKey` moved inside the per-provider `try`, so one provider's credential error becomes a `failed` entry instead of aborting the refresh |
| `apps/kimi-code/src/tui/commands/provider.ts` | modified | `handleRefreshCatalogCommand` aggregates `changed` + `failed` into one mixed label instead of returning on any failure |
| `packages/oauth/test/openai-compatible.test.ts` | added test | a provider with an unresolvable credential is reported as failed while a later provider is still refreshed |
| `apps/kimi-code/test/tui/commands/provider.test.ts` | added tests | mixed result label, failure-only label, fully successful label |

## Diff Highlights

```ts
// refreshProviderModels.ts
try {
  const apiKey = resolveProviderApiKey(provider, providerId);
  if (apiKey === undefined) continue;
  const models = await fetchOpenAIProviderModels(provider.baseUrl, apiKey, { ... });

// provider.ts
const changed = result.changed.length;
const failed = result.failed.length;
if (failed > 0) {
  const label =
    changed === 0
      ? 'Some catalogs failed to refresh.'
      : `Refreshed ${String(changed)} provider catalog${changed === 1 ? '' : 's'}; ${String(failed)} catalog${failed === 1 ? '' : 's'} failed.`;
  spinner.stop({ ok: false, label });
  host.showError(`Catalog refresh partial: ${reasons}`);
  return;
}
```

## Tests Added or Updated

- `packages/oauth/test/openai-compatible.test.ts`:
  `continues with the remaining providers when one credential cannot resolve`.
- `apps/kimi-code/test/tui/commands/provider.test.ts`:
  `reports both refreshed and failed catalogs for a mixed result`,
  `keeps the failure-only message when nothing was refreshed`,
  `reports a fully successful refresh with the changed count`.

## Local Verification

- `vitest run packages/oauth/test/openai-compatible.test.ts apps/kimi-code/test/tui/commands/provider.test.ts`
  → 77 passed (both new tests were red before the fix).
- `vitest run apps/kimi-code/test/tui/utils/refresh-providers.test.ts` → 21 passed.
- `vitest run packages/oauth/test/refreshProviderModels.test.ts` → 21 passed.
- `tsc -p packages/oauth/tsconfig.json --noEmit` → clean.
- `tsc -p apps/kimi-code/tsconfig.json --noEmit` → clean.
- `oxlint --type-aware --deny-warnings` on the four changed files → 0 warnings, 0 errors.

## Deviations from Assessment

None. Implemented the preferred remediation exactly as proposed.
