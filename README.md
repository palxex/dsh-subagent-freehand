# dsh-subagent-freehand

One-shot FreeHand subagent provider over the `freehand` CLI's JSON event
stream. Mirrors `@deepseek-ai/dsh-subagent-claude-code` in shape (typed event
stream → strict terminal result → typed failure facts), implemented at the
codex package's level (raw CLI spawn, no SDK) because FreeHand publishes no
SDK.

## How it works

Every accepted run spawns the installed `freehand` CLI in the delegating
session's workspace:

```
freehand --json -p <task> [--model <model>]
```

FreeHand emits one JSON event per line on stdout: `session`, `model_call`,
`text`/`reasoning` deltas, `tool_start`/`tool_end`, diagnostic events
(`retry`, `transport_fallback`, `compaction*`, `context_edit`), and a terminal
`result` with `status` (`done` / `replied` / `error` /
`stopped_usage_limit` / `interrupted`), `summary`, and `usage`.

Only a strict `status: done|replied` terminal result completes the run. Its
`summary` becomes the shared run's text output. Everything else maps to typed
failure facts (`limit` for `stopped_usage_limit`, `product-error` for
`error`, `invalid-result` when the stream ends without a terminal result,
`process` when the CLI exits early) in the same shape as the Claude Code and
Codex providers.

The real CLI process is spawned through the shared subprocess seam, so
termination ladders, quiescence proof, and diagnostic stderr forwarding match
the other product subagents.

## Config

| field | default | meaning |
|---|---|---|
| `providerName` | `freehand` | registry name on `ctx.subagents` |
| `executable` | `/home/palxex/gst/magpie-work/.venv/bin/freehand` | absolute path of the CLI entry |
| `model` | (none) | forwarded as `--model`; omitted preserves FreeHand's own config |
| `env` | `{}` | layered over the seam's credential-scrubbed parent environment |
| `disposeGraceMs` | `3000` | subprocess termination grace |

FreeHand's own `~/.freehand/config.json` selects the provider, `api_base`,
key env, and default model (this deployment routes through magpie
`group/dsh-auto`). The provider-level `model` overrides only the model.

## Installation

The package lives at `/home/palxex/gst/dsh-subagent-freehand/` (source of
truth; `lib/` is a plain copy of `src/` — no build step). It is installed by
copying into the profile's `node_modules` and adding the package name to the
profile's `dsh.profile.bundles` list in `package.json`:

```bash
cp -r /home/palxex/gst/dsh-subagent-freehand ~/.dsh/profiles/web/node_modules/
rm -rf ~/.dsh/profiles/web/node_modules/dsh-subagent-freehand/{node_modules,test}
# then add "dsh-subagent-freehand" to ~/.dsh/profiles/web/package.json
# dsh.profile.bundles (after dsh-model-capability-alignment), and restart dsh-web
```

The bundle's `cordis.patch.yml` then inserts two entries: the provider plugin
itself and one `@deepseek-ai/dsh-tool-subagent` instance with
`toolName: subagent_freehand`, `provider: freehand`,
`maxDepth: provider-managed` — the same composition the official Claude Code
and Codex bundles use.

## Tests

```bash
cd /home/palxex/gst/dsh-subagent-freehand
node --test test/*.spec.js    # offline: scripted streams through a fake seam
node test/live-run.mjs        # live: real freehand against the magpie gateway
```

## Known limitations

- Only text tasks are accepted; image blocks are rejected before the process
  boundary, mirroring the sibling providers' one-shot text contract.
- The provider cannot resume a FreeHand session: each run is one-shot, like
  the official providers' runs. FreeHand session continuity stays inside the
  CLI (`-c` / `--resume`).
- Failure diagnostics name the stage and category but keep FreeHand's own
  stderr outside the model-visible result, matching the sibling providers.
