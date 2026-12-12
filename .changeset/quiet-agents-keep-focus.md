---
'playwriter': patch
---

Stop agent automation from stealing the user's foreground app.

- The relay now no-ops `Page.bringToFront` and `Target.activateTarget`. Screenshots, clicks and typing all work on background tabs without them.
- On macOS the relay runs a small focus guard while CDP commands are flowing. When a click opens a new tab or popup (`window.open`, `target=_blank`, OAuth login buttons), Chrome activates its window. The guard sees Chrome take the front with no user mouse click or modifier key, and re-activates the app the user was in (about 150 ms flash instead of a permanent focus steal).

Set `PLAYWRITER_ALLOW_FOCUS_STEAL=1` in the relay environment to restore the old behavior.
