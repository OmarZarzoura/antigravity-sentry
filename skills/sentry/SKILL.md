---
name: sentry
description: >-
  Control and inspect SENTRY (status, on/off, smart rules, model guard, waste nudges,
  delete guard, budget cap, daily recap, 7-day efficiency report, or opening the SENTRY Overwatch cockpit).
  Use when the user runs /sentry or asks about SENTRY settings, deployed agents, spend/efficiency reports, or SENTRY Overwatch.
---

# SENTRY Command Runner

Run SENTRY's CLI helper against the user's requested subcommand and present its output cleanly.

## Steps

1. Locate `cli.mjs` inside this plugin (`~/.gemini/config/plugins/muka/lib/cli.mjs`).
2. Run it via `run_command` with the user's subcommand arguments (defaulting to `status` if none given):
   - `node ~/.gemini/config/plugins/muka/lib/cli.mjs status`
   - `node ~/.gemini/config/plugins/muka/lib/cli.mjs smart off`
   - `node ~/.gemini/config/plugins/muka/lib/cli.mjs guard on`
   - `node ~/.gemini/config/plugins/muka/lib/cli.mjs budget 5`
   - `node ~/.gemini/config/plugins/muka/lib/cli.mjs report 7`
   - `node ~/.gemini/config/plugins/muka/lib/cli.mjs recap`
   - `node ~/.gemini/config/plugins/muka/lib/cli.mjs guard last`
3. Present the exact CLI output cleanly to the user.
4. Surface the SENTRY Overwatch Aux Pane pill on its own line:

[SENTRY](sidecar://muka/muka_panel/)
