---
name: sentry-cache
description: >-
  Inspect, search, seed, enable, disable, or clear SENTRY's automatic Semantic Memory Cache
  so recurring prompts reuse previously solved context, mapped files, and takeaways instead of burning redundant tokens.
---

# SENTRY Semantic Memory Cache (`/sentry-cache`)

Run SENTRY's CLI cache helper and present results clearly.

## Commands

- Status & savings summary:
  `node ~/.gemini/config/plugins/muka/lib/cli.mjs cache status`
- Warm cache from past root conversations:
  `node ~/.gemini/config/plugins/muka/lib/cli.mjs cache seed`
- Search cached tasks before launching fresh searches:
  `node ~/.gemini/config/plugins/muka/lib/cli.mjs cache search "<query>"`
- Toggle automatic Semantic Cache on/off:
  `node ~/.gemini/config/plugins/muka/lib/cli.mjs cache on`
  `node ~/.gemini/config/plugins/muka/lib/cli.mjs cache off`
- Clear cached entries:
  `node ~/.gemini/config/plugins/muka/lib/cli.mjs cache clear`

Surface SENTRY Overwatch on its own line when helpful:

[SENTRY](sidecar://muka/muka_panel/)
