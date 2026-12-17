# Bug Assessment: refresh-catalog stops reporting after one catalog fails

- **Slug**: refresh-catalog-partial-failure
- **Created**: 2026-12-13
- **Source**: pasted text
- **Verdict**: valid
- **Severity**: medium

## Report (verbatim or summarized)

> when a catalog fails to refresh ✗ Some catalogs failed to refresh. on
> 'refresh-catalog' slash command, it should still continue to complete all
> catalogs, instead of failing and not continue, it is ambiguous if it updates
> the successful ones so it should allow message of mixed, 3 updated 1 failed
> kind of message.

## Symptom

Running `/refresh-catalog` with several OpenAI-compatible providers, where at
least one provider fails, ends with `✗ Some catalogs failed to refresh.` and no
information about the providers that were successfully updated. It is
impossible to tell from the message whether the successful catalogs were
applied. Expected: the command refreshes every catalog and reports a mixed
result such as `Refreshed 3 provider catalogs; 1 catalog failed.`

## Reproduction

1. Configure two OpenAI-compatible providers with API keys; make one endpoint
   return HTTP 500 (or give one provider a credential that cannot resolve).
2. Run `/refresh-catalog`.
3. Observe `✗ Some catalogs failed to refresh.` with only the failure reason;
   the successfully refreshed provider is never reported.
4. With a provider whose `api_key_env` is unset, the whole command aborts with
   `Catalog refresh failed: ...` and the other providers are never attempted.

## Suspected Code Paths

- `apps/kimi-code/src/tui/commands/provider.ts:816` — `handleRefreshCatalogCommand`
  returns as soon as `result.failed.length > 0`, so `result.changed` is never
  reported and the spinner is always marked failed.
- `packages/oauth/src/refreshProviderModels.ts:821` — `refreshProviderCatalog`
  collects per-provider failures and continues, already returning
  `{ changed, unchanged, failed }`.
- `packages/oauth/src/refreshProviderModels.ts:842` — `resolveProviderApiKey`
  runs outside the per-provider `try`, so a credential conflict or a missing
  `api_key_env` throws out of the whole loop and aborts the remaining catalogs.
- `apps/kimi-code/src/tui/utils/refresh-providers.ts:40` — thin wrapper used by
  the slash command.

## Root Cause Hypothesis

High confidence: two independent defects. (1) The TUI handler treats any
failure as a total failure and discards the successful changes from the
message. (2) The per-provider credential resolution sits outside the loop's
`try`/`catch`, so one provider's credential error aborts the entire refresh
instead of being recorded in `failed` and continuing.

## Proposed Remediation

**Preferred**: move `resolveProviderApiKey` inside the per-provider
`try`/`catch` in `refreshProviderCatalog`, and make
`handleRefreshCatalogCommand` aggregate: when `changed.length > 0` and
`failed.length > 0`, stop the spinner with a mixed label
(`Refreshed N provider catalogs; M catalog(s) failed.`) and still show the
failure reasons; keep the existing message when nothing was refreshed.

**Files likely to change**:
- `packages/oauth/src/refreshProviderModels.ts`
- `apps/kimi-code/src/tui/commands/provider.ts`

**Tests to add or update**:
- `packages/oauth/test/openai-compatible.test.ts`: one provider with an
  unresolvable credential must land in `failed` while a later provider is
  still refreshed.
- `apps/kimi-code/test/tui/commands/provider.test.ts`: a mixed result must
  produce a label carrying both counts, plus the failure detail.

## Risks & Considerations

- Message wording is user-visible; keep singular/plural correct.
- The credential error must stay visible in the failure reason, not be
  swallowed.

## Open Questions

- None.
