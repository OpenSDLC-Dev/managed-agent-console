# STATE.md — Active work

Conventions: [AGENTS.md](./AGENTS.md) · changes: [CHANGELOG.md](./CHANGELOG.md).

## Active work

The [session cost and budget contract](./docs/plan/15_session-cost-budget.md) supplies the read-only fields used in the directory, Quickview, session detail and Threads. New sessions display the Gateway’s CNY settlement. Historical USD amounts retain their currency.

The [Sessions directory comparison](./docs/design-reference.md#sessions-directory--checked-2026-11-29) covers creator selection, list cost and returning to the original results from detail.

The [Usage controls browser checks](./test/e2e/select-spacing.spec.ts) cover the sidebar destination, narrow filters, keyboard selection and system pickers.
The [Usage chart checks](./test/e2e/usage.spec.ts) cover desktop and phone chart edges and the cost card below a narrow plot.

The [typography checks](./test/e2e/typography.spec.ts) cover page titles across all seven sidebar groups in both themes, browser font preferences, chart dates, the Playground editor and transcript widths.

The [text field focus checks](./test/e2e/focus-visible.spec.ts) cover password entry, search, composers and the Playground tool schema in the [reference field states](./docs/design-reference.md#text-field-focus--checked-2026-12-01).

[Plan 12](./docs/plan/12_console-color.md) records chart, icon and code color differences. Its [browser regressions](./test/e2e/console-colors.spec.ts) exercise both themes.

[Workspace management](./test/e2e/workspace-management.spec.ts) covers creation, grants, switching and archive. Workspace URLs select their own scope per tab. Grant changes release resource caches and in-flight streams. The [two-tab browser contract](./test/e2e/workspace-clients.spec.ts) accompanies [Platform plan 42](https://github.com/OpenSDLC-Dev/managed-agent-platform/blob/main/docs/plan/42_multi-tenant-activation.md). See the [page addresses](./README.md), [change for existing bookmarks](./CHANGELOG.md) and [Agents directory reload and history checks](./test/e2e/agent-inspector.spec.ts).

The Agents workspace Overview, guided Create and directory creation flows are ready for owner verification.
See the [Claude comparison and acceptance steps](./docs/agents-console-comparison.md).

### Owner verification

Owner verification of the live Session / child SSE alignment from
[recordings #8](https://github.com/OpenSDLC-Dev/managed-agents-wire-recordings/issues/8):
reconnect reconciliation, preview lifecycle and transcript cards on platform
0.4.0 with console 0.7.0, after [release #121](https://github.com/OpenSDLC-Dev/managed-agent-console/pull/121)
and local Docker delivery. Preserve the #7 acceptance fixture.

The [header search browser tests](./test/e2e/command-palette.spec.ts) cover page and documentation groups, keyboard activation and workspace destinations. Reference observations and capability boundaries are in the [design reference](./docs/design-reference.md).

Stop after delivery. Scheduled execution #9 and OAuth #10 remain deferred.
