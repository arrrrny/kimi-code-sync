# kimi-inspect

Web inspector for a running Kimi Code engine (workspaces, sessions, agents,
and the scoped DI registry).

> **Suspended.** The upstream restructure removed the `/api/v1/debug` RPC
> surface (and the `--debug-endpoints` flag) this inspector talks to, and the
> `@moonshot-ai/transcript` client it was built on is gone as well. The app is
> excluded from the root build and lint graphs (see
> `.changeset/kimi-inspect-build-graph-exclusion.md`); its source stays in the
> tree until it is ported onto the kap-server conversation feed and the public
> REST/WS surface.

## Run

`pnpm --filter @moonshot-ai/kimi-inspect dev` starts the Vite dev server: it
proxies `/api` to a kap-server (`KIMI_SERVER_URL`, default
`http://127.0.0.1:58627`) and auto-discovers running instances
(`~/.kimi-code/server/instances`); switch servers from the header dropdown.

The current source still targets the removed debug surface, so a connection
fails with a blocking "Debug surface unavailable" screen.

## Views (left icon rail)

- **Chat workspace** — session list (activity badges from the global-events WS)
  plus a transcript-driven per-session chat; the right dock hosts the
  Agent-scope Service panels, a plan lookup card, and the transcript audit
  panel. The Session scope has its own column (pending interactions + session
  Service panels, and a State tab).
- **Search** — cross-session full-text search over `POST /api/v1/search`
  (cursor-paged; exact-match maps to the API's `literal` mode; a `live`/`index`
  badge shows which server route served the results).
- **Model Catalog** — every provider with its models and the default marker,
  with per-model ping and session creation actions.
- **App / Workspace Services** — the full Service reflection over the App
  scope, and over each Workspace scope (picked via the directory browser;
  workspace handlers materialize on demand).
- **DI** — the engine's Service × Effect × DI debug surface, four panels fed
  by the App-scope debug Services (`IDebugLedgerService` / `IDebugGraphService`
  / `IDebugCascadeService`) and refreshed eagerly off the `event.di.unit_changed`
  WS frame:
  - **Unit tree** — scope → unit → ledger entries (label, five-state
    `Pending / Activating / Active / Unloading / Failed`, uid, `pinned` flag,
    unit error object), with **unprovide / update / dispose** triggers.
  - **Graph** — the dependency DAG (instance edges across scopes + collection
    edges).
  - **Cascade** — the cascade transaction history ring (changes, contagion set,
    torn-down / rebuilt / failed, abort wait, duration).
  - **Pending** — the waiting area: units parked on unsatisfied dependencies
    with their missing-token sets.

## Notes for maintainers

- The channel layer (`src/channel/`) is a VS Code-style `ProxyChannel` built
  around the removed `GET /api/v1/debug/channels` descriptor listing (it used
  to enumerate every scoped Service, no whitelist); the port moves it onto the
  public REST/WS surface.
- There is no Service-event push channel besides the global events listed
  above; panels fetch/refresh on demand (react-query, 15 s poll) plus the
  `event.di.unit_changed` invalidation for the DI view.
