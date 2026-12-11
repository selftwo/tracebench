# Read and review offline with Tracebench

From this Mac’s prepared checkout, run:

```sh
cd ~/projects/tracebench && ./bench start
```

Open `http://127.0.0.1:8799`. You can turn Wi-Fi off first. The built app needs Node.js 24 LTS or later, but doesn’t need npm, a login, or a model call. Press **Ctrl-C** to stop a server you started in that terminal. If the port is already in use, try the browser address first: Tracebench may already be running.

| When you want to… | Use this |
|---|---|
| Decide what to read | **Briefings → Review queue**. Filter by unread, read, pinned, changed, or decisions. **m** marks seen or unread; opening an item doesn’t change its status. |
| Read just enough, then inspect the detail | **Scan** shows source headings, lead paragraphs and evidence tables. Expand a section or press **s** for Full. Mark individual sections seen to spot changes later. With the reader focused, **j** and **k** move between blocks; outside the reader they move between queue items. |
| Follow the evidence and get back | Use **Open traces** or **/** to search. **Alt+←**, **Esc**, or the back breadcrumb returns to your prior reading position. In Compare, **d** jumps to the first recorded difference. Citation chips only jump when there’s an exact local match. |
| Leave a handoff | Select text or focus a block and press **a**. Choose **Directive**, **Freeze**, **Question**, **Bug**, **Keep**, or **Note**. Use **Copy Agent Brief** for notes and explicit decisions. Nothing runs automatically. |

**Keep notes private.** The working archive is `data/local/tracebench.db`. The archive and source profile are ignored by Git. Exports and packs contain private data; review before sharing. **Export Markdown** or **JSON** saves notes; `./bench export --since-last` returns new handoff annotations and decisions since the previous successful CLI handoff export.

**Before travel:** `npm run verify` checks the prepared archive with external requests blocked. If you’re offline and need to recover, use `./bench --json health` and reload the browser; don’t reinstall or re-import just to reopen it.
