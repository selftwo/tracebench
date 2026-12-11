# TraceBench

Read local briefings and recorded agent traces, compare runs, and write beside the source. Pin a quote, revisit draft revisions, and arrange drafts, evidence and ideas on a board. TraceBench serves a browser interface on loopback and stores records in local SQLite. It does not run a model, invoke a speech service, or execute saved directives.

## Start offline

Install **Node.js 24 or later**, then run this from your clone:

```sh
./bench start
```

Open `http://127.0.0.1:8799`. No package installation, build, account, or network connection is needed to launch the included example. To use a different port:

```sh
./bench start --port 8800
```

When `data/local/tracebench.db` exists, TraceBench opens that local archive. Otherwise, it creates and opens `data/demo/tracebench.db` from the entirely fictional records in [`examples/demo.mjs`](examples/demo.mjs). The example contains invented briefings, tool calls, and conflicting extraction results; none is a real transcript or an accuracy benchmark. Notes you add are stored locally and survive a restart.

Choose another database explicitly with:

```sh
TRACEBENCH_DB=/path/to/archive.db ./bench start
```

The [CLI reference](skill.md) describes search, annotations, exports, and private archive ingestion. TraceBench does not scan unrelated sessions just because you launch the reader. A recorded disagreement is not an accuracy grade, and a saved directive is not authorization to act.

## Architecture

The browser reads static assets from a loopback-only Node server and calls a small JSON API. Both the browser and CLI use the same trace archive and a separate studio database. Drafts and immutable revisions are guarded by a human-write transaction role; the supported agent CLI can submit margin records but cannot edit drafts. Apply checks the saved revision and exact quote before changing text. This is an app boundary, not OS isolation against a process that already controls the same Mac account. Full-text search uses SQLite FTS5; separate receipt tables track when you marked a briefing or section seen. Source text stays unchanged in Scan mode. A successful agent-brief copy or CLI handoff moves a local checkpoint; subsequent handoffs contain only new annotations and decisions.

| Layer | Location |
| --- | --- |
| Reader, review queue, trace comparison, writing pane and board | `ui/` |
| Loopback HTTP, SQLite, import adapters | `lib/` |
| CLI, local MCP server, and launcher | `bin/tracebench.mjs`, `bin/tracebench-mcp.mjs`, `bench` |
| Fictional archive and prebuilt browser assets | `examples/` |

## Local MCP server (zero dependencies)

Connect Claude Code, Codex, or any stdio JSON-RPC 2.0 MCP client with one command:

```sh
claude mcp add tracebench -- node /path/to/tracebench/bin/tracebench-mcp.mjs
```

Or add to any `mcpServers` JSON config: `{"tracebench":{"command":"node","args":["/path/to/tracebench/bin/tracebench-mcp.mjs"]}}`.

The MCP server exposes read-only archive/draft tools and margin collaboration tools (`tracebench_post_margin_note`, `tracebench_propose_edit_mark`, `tracebench_add_margin_card`). It opens the studio store with `human: false` and exposes zero tools that write or overwrite human draft prose.

## Runtime versus development packages

| Component | Needed to launch an offline clone? | Purpose |
| --- | --- | --- |
| Node.js 24+ | Yes | Runs the local server and its built-in SQLite database API. |
| Checked-in `examples/bundle/` | Yes; included in the clone | Browser assets intentionally committed so launch does not need a package install. Used when `dist/index.html` is absent. |
| npm development packages | No | Build browser assets, render imported Markdown, and run development/browser checks. |

There are no external Node runtime package dependencies for the bundled reader and its fictional example. Keep Node installed before going offline. The browser assets include their required browser-side code and do not load external fonts, scripts, or services.

## Develop and verify

Building and ingestion use development packages. Install them while online:

```sh
npm ci
npm run build
npm test
```

`npm run build` writes the local development browser build to `dist/`. The launcher prefers that build when present. To refresh the browser assets shipped with an offline clone:

```sh
npm run bundle:offline
node --test test/fresh-clone.test.mjs
```

Review and commit the generated `examples/bundle/` files with the source changes they represent. The fresh-clone test copies only the launch files and fictional example into an isolated temporary directory, excludes `node_modules`, `dist`, and existing databases, then launches on a free port and checks HTTP responses and persisted notes. It skips only when the offline bundle has not yet been generated.

For the full browser checks, install Playwright's Chromium while online with `npx playwright install chromium`, then run `npm run verify`.

## Keep private archives private

Keep private databases, source manifests, screenshots, packs, and exports in the ignored `data/` directory. Ingestion uses an explicit machine-local manifest at `data/local/sources.json`; do not commit one containing personal paths. The writing studio defaults to `data/local/tracebench.studio.db` beside the archive. Review exports and packs before sharing them: they may include the archive and your notes. Only fictional example data belongs in `examples/` and test fixtures.

## License

MIT. See [LICENSE](LICENSE). This license does not grant rights to private records you import.
