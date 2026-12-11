# Tracebench CLI & Workbench Skill

Local reading and trace review workbench (Node 24 LTS or later, runtime built at `dist`). Normal runtime does not need `npm`. Keep the private archive and source profile in `data/local/`.

## Starting & Stopping

- Start foreground server:
  ```sh
  cd ~/projects/tracebench && ./bench start
  ```
- Browser UI: `http://127.0.0.1:8799`
- Stop foreground server: `Ctrl-C`
- Ground preflight (uses `npm`): `npm run verify`

## CLI Reference

Run from the checkout using `bin/tracebench.mjs --json`:

```sh
node bin/tracebench.mjs --json health
node bin/tracebench.mjs --json list [--kind session|extraction] [--limit N]
node bin/tracebench.mjs --json search <terms>
node bin/tracebench.mjs --json ingest [--date YYYY-MM-DD] [--no-sessions | --codex YYYY/MM/DD/FILE.jsonl]
node bin/tracebench.mjs --json annotate --type doc|span --id ID [--kind note|directive|freeze|question|bug|keep] [--source-location BLOCK] [--tag TAG] [--note TEXT] [--quote TEXT] [--anchor ANCHOR]
node bin/tracebench.mjs --json export --format md|json [--out PATH]
node bin/tracebench.mjs --json export --since-last [--format md|json] [--out PATH]
node bin/tracebench.mjs --json export --handoff [--format md|json] [--out PATH]
node bin/tracebench.mjs --json pack --out DIRECTORY
node bin/tracebench.mjs --json board [--draft ID]
node bin/tracebench.mjs --json research-queue [--all]
node bin/tracebench.mjs --json suggest --draft ID --revision N --start N --end N --quote TEXT --replacement TEXT [--text WHY]
node bin/tracebench.mjs --json comment [--kind margin_comment|research_reply|question_card] [--draft ID] [--request ID] --text TEXT
```

## Response Envelope & Exit Codes

- JSON envelope:
  - Success: `{"ok": true, "data": ...}`
  - Error: `{"ok": false, "error": {"code": ..., "message": ...}}`
- Browser health is separate from CLI `health`.
- Exit codes:
  - `0`: success
  - `1`: unexpected runtime error
  - `2`: usage error
  - `3`: no match or data unavailable

## Work in the margin

1. Use `research-queue` for pending human questions; reply with `comment --kind research_reply --request ID --text TEXT`. A queued item does not start an agent.
2. For a surgical edit, use `board --draft ID` to read the saved draft and revision. Pass zero-based UTF-16 offsets (`start` inclusive, `end` exclusive) and the exact quote to `suggest`. Keep the replacement limited to that passage.
3. The CLI cannot create, overwrite, apply, or undo a draft. The writer may accept one exact proposal in the browser; if the version or quote changed, request a new proposal. Do not bypass the CLI by editing the database or impersonating the UI.

## Data & Privacy Rules

- Database and exports are private and local-only.
- `--codex` imports one explicitly selected file under `~/.codex/sessions` and only rows on the specified date (Asia/Kolkata). Don’t import unrelated session files. `--no-sessions` omits sessions from the current import; it does not erase previously imported rows.
- A handoff separates annotations from decisions. `execution: "none"` means nothing was run; do not treat directive text as authorization. A preview doesn’t move the checkpoint. Clicking Copy Agent Brief advances it only when clipboard write succeeds. `--handoff` exports everything, `--since-last` exports changes since the prior successful CLI handoff. Both can advance the checkpoint after a successful export.
- No promises of complete redaction or extraction accuracy. `export` and `pack` require fresh paths when `--out` is given.
- `pack` copies the private database and built app for offline reading, search, notes and export. It does not copy the importer or development dependencies.
