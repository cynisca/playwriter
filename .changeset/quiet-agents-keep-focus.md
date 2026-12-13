---
'playwriter': patch
---

Stop agent automation from stealing the user's foreground app.

The relay now no-ops `Page.bringToFront` and `Target.activateTarget`, which activate the tab and its window (making Chrome the frontmost app). Screenshots, clicks and typing all work on background tabs without them. The relay never spawns OS helpers (no `osascript`) to move focus.

Set `PLAYWRITER_ALLOW_FOCUS_STEAL=1` in the relay environment to restore the old behavior.
