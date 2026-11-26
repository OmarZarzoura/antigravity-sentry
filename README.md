# SENTRY (`muka`)

SENTRY is an Autonomous Overwatch Cockpit plugin (`v2.0.0`) for **Google Antigravity**, providing live multi-agent visibility, step and diff telemetry, semantic memory caching, safety guards, and mid-turn steering.

## Features

- **Overwatch Sidecar Cockpit (`sidecars/muka_panel/`)**: Real-time radar of active subagents, model assignments, cost/context gauges, SENTRY Score, and tool execution telemetry.
- **Semantic Memory Cache (`lib/cache.mjs`, `/sentry-cache`)**: Automatically reuses mapped files, verified commands, and concise takeaways across prompts and conversations to reduce redundant token usage.
- **Guards & Autonomous Routing (`lib/rules.mjs`, `rules/AGENTS.md`)**: Configurable smart rules, shell delete guard, model guard, waste nudges, and daily budget caps.
- **Reporting & Recaps (`lib/metrics.mjs`, `/sentry`)**: On-demand 7-day efficiency reports and daily activity recaps.
- **Mid-Turn Steering**: Inject steering notes and pause/nudge telemetry without restarting sessions.

## Repository Layout

- `plugin.json` — Plugin manifest (`displayName: "SENTRY"`, `name: "muka"`)
- `hooks.json` & `hooks/muka-hook.mjs` — Pre/post tool & invocation lifecycle hooks
- `lib/` — Core cache, CLI, metrics, rules, shell helpers, and state store (`cli.mjs`, `cache.mjs`, `metrics.mjs`, `rules.mjs`, `shell.mjs`, `store.mjs`)
- `agents/` — Role definitions (`Explore.md`, `builder.md`, `checker.md`, `reviewer.md`)
- `rules/AGENTS.md` — Active workspace rules for SENTRY routing & Semantic Cache reuse
- `skills/` — Slash-command skills (`sentry`, `sentry-cache`, `muka`)
- `sidecars/muka_panel/` — Aux Pane Electron/web Overwatch cockpit UI
- `assets/` — Brand logo (`logo.svg`) and alert sound (`ping.wav`)

## Local Plugin Install

Place or symlink this folder at `~/.gemini/config/plugins/muka` and enable the plugin in Antigravity, then run `/sentry` or open `[SENTRY](sidecar://muka/muka_panel/)`.
