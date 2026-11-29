# dsh-plugin-claude-import

Import [Claude Code](https://docs.anthropic.com/en/docs/claude-code) sessions (`~/.claude/projects/*.jsonl`) into [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) as **continuable context** — an auto-summary chain, the last task, the file footprint, and the tail state — rather than an event replay.

The plugin is the DSH-native port of [claude-code-to-dsh](https://github.com/changhang155/claude-code-to-dsh) (a zero-dependency Python CLI that produces the same seed / markdown documents).

## Features

- **Agent tools** (host half):
  - `claude_session_list` — list sessions under `~/.claude/projects` (id / project / title / mtime / size / message stats).
  - `claude_session_import` — import one session as a **seed** context block (paste-ready for a new session) or a full **markdown** continuation document; with `createSession=true` it creates a new DSH session in the Claude session's project directory and delivers the context as its first message.
- **Web GUI** (client half): a "Claude 导入" action in the conversation header — enter a session id (empty = most recent) and the plugin creates a new DSH session, opens it, and seeds the import instruction.

## Requirements

- `dsh` ≥ `0.2.2-rc.5` (npm: `npx @deepseek-ai/dsh web`), Node.js ≥ 24.9 (the version the DSH runtime itself requires).
- A local Claude Code installation with sessions under `~/.claude/projects` (the plugin reads them from the dsh host process).

## Installation

### One command (bundle flow, recommended)

```sh
dsh plugin --profile web add dsh-plugin-claude-import
```

The package declares `dsh.bundle`, so `dsh plugin` links it, appends it to the profile's bundles, and applies its patch layer (which inserts the plugin row). Restart `dsh web` and verify:

```sh
dsh --profile web --dump-config | grep claude
```

### Manual (into an existing profile)

```sh
cd ~/.dsh/profiles/web
pnpm add dsh-plugin-claude-import
```

Then register the row in `~/.dsh/profiles/web/cordis.patch.yml`:

```yaml
- insert:
    - id: claude-import
      name: 'dsh-plugin-claude-import'
```

Restart `dsh web`.

### From GitHub

No build step is required (plain JS), so a git install works without a `prepare` script:

```sh
dsh plugin --profile web add github:changhang155/dsh-plugin-claude-import#<sha>
```

If pnpm refuses to run scripts, allow the build in the profile's `pnpm-workspace.yaml` (`allowBuilds: dsh-plugin-claude-import: true`) and re-run the add.

### Peer dependencies

The plugin uses `@deepseek-ai/cordis`, `@deepseek-ai/dsh-tools`, and `@deepseek-ai/schemastery` as peers, resolved from the dsh installation. When installing into a fresh profile, ensure those are present (the web profile already bundles them; a bare profile may need `pnpm add` of the peers or symlinks to the dsh install's `node_modules/@deepseek-ai`).

The panel reads the session list over a Host route (`GET /api/claude-import/sessions`) and shows
the sessions with their resolved titles, project and message counts, so you pick one instead of
typing an id. The route is served by the same composition that runs the tools.

It also injects the Host services `workspaceRegistry` and `sessionController`. Those ship with the DSH composition rather than as installable peers, so no extra package is needed — but a profile that omits either service keeps the plugin unmounted (cordis waits for every injected service).

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `projectsRoot` | `~/.claude/projects` | Root both tools scan for session JSONL. A leading `~` is expanded. |

Sessions are classified by the `entrypoint` Claude records on its rows: `desktop`
(`claude-desktop`), `cli`, or `sdk`. `claude_session_list` takes a `source` filter, and the panel
lists Desktop sessions by default with a toggle for the others.

Titles come from the session itself, best source first: the real title Claude Desktop records
for that session (joined from `claude-code-sessions/*/local_*.json` by `cliSessionId`), an
`ai-title` row, a `summary` row, or the first user prompt with greetings and fork preambles
stripped. CLI-only sessions have no Desktop metadata, so they fall back to the prompt.

Point it elsewhere when your sessions live on another machine, in a backup, or on a mounted drive — the bundle patch takes the value directly:

```yaml
# your profile's cordis.patch.yml — target the row the bundle already inserted
- id: claude-import
  name: 'dsh-plugin-claude-import'
  config:
    projectsRoot: /mnt/backup/claude-projects
```

### Delete a DSH session

Right-click any Session in the sidebar and choose **Delete session…**. DSH has no delete
operation, only Archive, so deletion is a sequence that uses the Host's own state changes:

1. rename the Session to `(deleted)`, so any row still on screen says what it is
2. archive it — `archiveSession(id, { stopActivity: true })` — the durable archive set that
   removes the row from the visible list and stops running work
3. remove the log and the projection-cache row

The plugin never rewrites `workspace.json`: that file belongs to the running registry, and
editing it behind the Host is how stored state and live state diverge. The archive entry stays
as a tombstone titled `(deleted)` — it hides the Session and needs no file surgery.

Archiving through the Host before removing files is what keeps a live Session from lingering as
a ghost row until the next restart. Sessions that belong to no Workspace have
no delete affordance in the UI at all, which is what this covers. The Host route is
`POST /api/claude-import/delete-session` with `{ sessionId }`.

`claude_session_list` additionally accepts a per-call `projectsRoot`, which overrides the configured value for that call only; `claude_session_import` accepts a literal `.jsonl` path, so a one-off import outside the configured root works without changing configuration.

## Usage

**From the agent:** ask for the list, then import:

```
请列出 Claude Code 的历史会话。
把会话 <id> 导入为 seed,并在其项目目录下新建一个 DSH 会话。
```

The tool `claude_session_import` accepts:

| parameter | meaning |
|---|---|
| `sessionId` | 8-char prefix, full id, or a full `.jsonl` path |
| `format` | `seed` (default) or `markdown` |
| `createSession` | create a new DSH session in the Claude project dir and deliver the context as its first message |

**From the Web GUI:** click **Import from Claude** in the conversation header, optionally type a session id, and press 导入. A new session is created and opened; its agent reports the title, touched files, and open threads.

## Compatibility

DeepSeek Harness is in developer preview — **compatibility-breaking changes are expected**. This plugin targets the `0.2.x` line (peer ranges use `^0.2.2-rc.5`) and is verified against `0.2.2-rc.5`.

`0.2.0` is a breaking release for a breaking DSH: the `apiProxy` service and the `@deepseek-ai/dsh-host-apiproxy` package it came from ended at DSH `0.1.1-rc.2`, so `createSession=true` now drives `ctx.workspaceRegistry.create()` plus `ctx.sessionController.create()` / `.prompt()` in process. The client contract (`window.__ModuleLoader__` and the `conversation.session.header.actions` slot) did not change, so the browser half is untouched. Install `0.1.0` for DSH `0.1.x`; the git tag keeps it.

The import is heuristic: session titles come from Claude's `ai-title` / `summary` rows; the "touched files" list only covers Write/Edit (and Read) tool calls; local-command-mode sessions (mostly command injection) are detected and annotated rather than misread as conversation.

## Development

```sh
git clone https://github.com/changhang155/dsh-plugin-claude-import
cd dsh-plugin-claude-import
npm test            # node --test tests/ (no dependencies)
node --check lib/index.js lib/client.js lib/parse.js
```

Layout:

- `lib/index.js` — host half: registers the two agent tools (`defineTool` from `@deepseek-ai/dsh-tools`).
- `lib/client.js` — client half: the Web GUI dock (loaded via the client runner).
- `lib/parse.js` — pure-Node Claude Code JSONL parser (no dependencies).
- `tests/host.test.mjs` — drives the tools through a fake `ctx` to pin the injected-service contract, including `createSession=true`.
- `cordis.patch.yml` — the bundle patch layer that activates the plugin.

## License

MIT — see [LICENSE](LICENSE). Mark the repository with the [`dsh-plugin`](https://github.com/topics/dsh-plugin) topic for discoverability.
