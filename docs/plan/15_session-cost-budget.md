---
status: archived
---

# Reported session cost and budget

[Console #313](https://github.com/OpenSDLC-Dev/managed-agent-console/issues/313) consumes the [Platform cost and budget contract](https://github.com/OpenSDLC-Dev/managed-agent-platform/issues/1102). The maintainer approved read-only presentation. The scope includes the Sessions directory, Quickview, the session inspector and the thread list and inspector.

1. Use the cost and shared cap delivered with the workspace-scoped session. Show an explicit cap beside the cost in compact views. Show a thread's own cost on its row and in its inspector.
2. Display CNY in yuan using exact integer fen. Previously reported USD retains its dollar sign. Preserve exact minor units, a reported zero, a missing cost, no cap and an unavailable budget. Keep cost lookup within the existing session and thread queries.
3. Exercise one capped session through all views, reload a child link and check the different child amount. Cover a free session and an unpriced session. Compare the authenticated Claude reference and the merged local Docker deployment.
