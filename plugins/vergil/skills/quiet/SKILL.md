---
name: quiet
description: Stop Vergil warning about one finding, list what is silenced, or bring one back. Runs only when the user types /vergil:quiet.
disable-model-invocation: true
allowed-tools: Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/vergil.mjs" quiet:*)
argument-hint: "[undo] [code]"
---

The user typed: `/vergil:quiet $ARGUMENTS`

1. The arguments must be empty, a code, or `undo` and a code. A code is exactly 6 characters, each 0-9 or
   a-f (capitals are fine). If they are anything else, don't run anything: reply "Usage: /vergil:quiet
   (lists what you silenced), /vergil:quiet <code>, or /vergil:quiet undo <code>." and stop.
2. Otherwise run exactly this, once, with the arguments as typed:
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/vergil.mjs" quiet $ARGUMENTS`
3. Reply with what it printed, in one or two short sentences. Don't add or change anything, and never
   silence, or bring back, a finding the user didn't name.
