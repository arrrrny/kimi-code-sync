# Bug Test: refresh-catalog stops after one catalog fails and hides the successful ones

- **Slug**: refresh-catalog-partial-failure
- **Tested**: 2026-12-13
- **Assessment**: ./assessment.md
- **Fix**: ./fix.md
- **Verdict**: verified

## Reproduction

The live reproduction needs several configured OpenAI-compatible providers with
one failing endpoint or an unresolvable credential. It was not run against real
providers in this environment; the exact code paths are covered by unit tests
with a fake host and a stubbed `fetch`.

## Tests Run

- `vitest run packages/oauth/test/openai-compatible.test.ts apps/kimi-code/test/tui/commands/provider.test.ts`
  → **77 passed**. The two new tests failed before the fix:
  - `continues with the remaining providers when one credential cannot resolve`
    rejected with the `api_key_env` error instead of returning a result.
  - `reports both refreshed and failed catalogs for a mixed result` received
    `Some catalogs failed to refresh.` instead of the mixed label.
- `vitest run apps/kimi-code/test/tui/utils/refresh-providers.test.ts` → **21 passed**.
- `vitest run packages/oauth/test/refreshProviderModels.test.ts` → **21 passed**.
- `tsc -p packages/oauth/tsconfig.json --noEmit` → clean.
- `tsc -p apps/kimi-code/tsconfig.json --noEmit` → clean.
- `oxlint --type-aware --deny-warnings` on the four changed files → 0 warnings, 0 errors.

## What the new tests pin down

- A provider whose credential cannot be resolved lands in `failed` with the
  reason, while the next provider is still fetched and lands in `changed`.
- A mixed result renders both counts in one label and still surfaces the
  failure reasons.
- A failure-only result keeps the original message.
- A fully successful result keeps the changed-count message.

## Verdict

**verified** — the changed code paths are covered by passing unit tests,
typecheck, and lint; the live multi-provider reproduction was not runnable in
this environment.
