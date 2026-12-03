"use client";

import { surfacePaths } from "@/lib/routes";
import { sessionListHref } from "@/lib/session-directory-navigation";
import {
  Fragment,
  Suspense,
  use,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Link from "@/components/shell/workspace-navigation";
import { useWorkspaceRouter as useRouter } from "@/components/shell/workspace-navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Copy, PanelRight } from "lucide-react";
import { Input } from "@/components/ui/input";
import { useListFilters } from "@/lib/use-list-filters";
import { CopyIdButton } from "@/components/console/copy-id";
import {
  activeTimeLabel,
  lastSessionActivity,
  SessionElapsed,
  SessionTokenSummary,
} from "@/components/console/session-metrics";
import { TurnContents } from "@/components/console/session-turn";
import { groupSessionTurns } from "@/lib/session-trace/turns";
import { SessionTimeline } from "@/components/console/session-timeline";
import { SessionCostWithBudget } from "@/components/console/session-cost";
import { SessionThreadPreview } from "@/components/console/session-thread-preview";
import {
  SessionWorkspacePanel,
  SESSION_INSPECTORS,
  type SessionInspectorTab,
} from "@/components/console/session-workspace-panel";
import {
  SessionOverview,
  SessionEventIndex,
  SessionToolIndex,
} from "@/components/console/session-workspace-views";
import { eventSearchText } from "@/lib/session-trace/summary";
import { PageHeader } from "@/components/shell/page-header";
import { Breadcrumb } from "@/components/console/breadcrumb";
import { DetailSection } from "@/components/console/detail";
import {
  ArchivedBadge,
  EmptyState,
  ErrorState,
  IdCode,
  StatusBadge,
  DetailSkeleton,
  ListSkeleton,
} from "@/components/console/bits";
import {
  DebugRow,
  EventDetailPanel,
  IdleBand,
  TranscriptCard,
  StreamingPreview,
} from "@/components/console/event-row";
import {
  ApprovalBanner,
  useToolApprovals,
} from "@/components/console/approval-banner";
import { Composer } from "@/components/console/composer";
import { SessionActions } from "@/components/console/session-actions";
import { SessionResources } from "@/components/console/session-resources";
import { SessionThreads } from "@/components/console/session-threads";
import { SessionOutcomes } from "@/components/console/session-outcomes";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { copyText } from "@/lib/copy-text";
import {
  useSession,
  useSessionThreads,
  useEnvironment,
} from "@/lib/platform/queries";
import { PlatformError } from "@/lib/platform/http";
import { useSessionTrace } from "@/lib/session-trace/use-session-trace";
import { latestStatus, pendingToolUses } from "@/lib/session-trace/store";
import {
  ageLabel,
  idleGaps,
  modelSpanDurations,
  offsetLabel,
} from "@/lib/session-trace/timing";
import { useNow } from "@/lib/session-trace/use-now";
import type { Session, SessionEvent } from "@/lib/platform/types";

const FILTERS: { key: string; label: string; types?: string[] }[] = [
  { key: "all", label: "All" },
  {
    key: "messages",
    label: "Messages",
    types: [
      "user.message",
      "agent.message",
      "agent.thinking",
      "agent.thread_message_sent",
      "agent.thread_message_received",
    ],
  },
  {
    key: "tools",
    label: "Tools",
    types: [
      "agent.tool_use",
      "agent.tool_result",
      "agent.mcp_tool_use",
      "agent.mcp_tool_result",
      "agent.custom_tool_use",
      "user.tool_result",
      "user.custom_tool_result",
      "user.tool_confirmation",
    ],
  },
  {
    key: "status",
    label: "Status",
    types: [
      "session.status_running",
      "session.status_idle",
      "session.status_rescheduled",
      "session.status_terminated",
      "session.thread_status_running",
      "session.thread_status_idle",
      "session.thread_status_rescheduled",
      "session.thread_status_terminated",
      "session.error",
      "session.updated",
    ],
  },
  {
    key: "spans",
    label: "Model spans",
    types: ["span.model_request_start", "span.model_request_end"],
  },
  {
    key: "outcomes",
    label: "Outcomes",
    types: [
      "user.define_outcome",
      "span.outcome_evaluation_start",
      "span.outcome_evaluation_ongoing",
      "span.outcome_evaluation_end",
    ],
  },
];

const CONNECTION_LABEL = {
  connecting: "connecting…",
  live: "live",
  reconnecting: "reconnecting…",
  closed: "stream closed",
} as const;

function SessionChips({
  session,
  events,
}: {
  session: Session;
  events: SessionEvent[];
}) {
  const chip = "flex items-center gap-1 font-normal";
  const environment = useEnvironment(session.environment_id);
  const last = useMemo(
    () => lastSessionActivity(session, events),
    [session, events],
  );
  const age = ageLabel(last, useNow());
  const active = activeTimeLabel(session.usage?.active_seconds);
  return (
    <div
      className="flex flex-wrap items-center gap-1.5 pb-3"
      data-testid="session-chips"
    >
      <Badge variant="outline" className={chip}>
        <CopyIdButton id={session.id} showValue />
      </Badge>
      <Badge variant="outline" className={chip}>
        <Link
          href={`${surfacePaths.agents}/${session.agent.id}?version=${session.agent.version}`}
          className="hover:underline"
        >
          {session.agent.name} · v{session.agent.version}
        </Link>
      </Badge>
      <Badge variant="outline" className={chip}>
        <Link
          href={`${surfacePaths.environments}/${session.environment_id}`}
          className="hover:underline"
        >
          {environment.data?.name || <IdCode id={session.environment_id} />}
        </Link>
      </Badge>
      {session.resources.length > 0 && (
        <Badge
          variant="outline"
          className={chip}
          title={session.resources.map((r) => r.mount_path).join(", ")}
          data-resource-count={session.resources.length}
        >
          {session.resources.length} resource
          {session.resources.length === 1 ? "" : "s"}
        </Badge>
      )}
      {session.vault_ids.map((vaultId) => (
        <Badge key={vaultId} variant="outline" className={chip}>
          <Link
            href={`${surfacePaths.vaults}/${vaultId}`}
            className="hover:underline"
          >
            <IdCode id={vaultId} />
          </Link>
        </Badge>
      ))}
      <Badge variant="outline" className={cn(chip, "text-muted-foreground")}>
        <SessionTokenSummary usage={session.usage} />
      </Badge>
      <Badge variant="outline" className={chip}>
        Cost{" "}
        <SessionCostWithBudget
          cost={session.usage?.list_cost}
          budget={session.budget}
        />
      </Badge>
      {active && (
        <Badge
          variant="outline"
          className={chip}
          data-active-seconds={session.usage.active_seconds}
        >
          Active {active}
        </Badge>
      )}
      <span className="rounded-md border px-2 py-0.5 text-xs empty:hidden">
        <SessionElapsed session={session} events={events} />
      </span>
      {age && (
        <Badge
          variant="outline"
          className={cn(chip, "text-muted-foreground")}
          title={last}
        >
          Last activity {age}
        </Badge>
      )}
    </div>
  );
}

/** Copies the persisted trace as JSON — pasting a trace into an issue. */
function CopyAllButton({ events }: { events: SessionEvent[] }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="ghost"
      size="sm"
      className="ml-auto h-7 text-muted-foreground"
      disabled={events.length === 0}
      onClick={() => {
        void copyText(JSON.stringify(events, null, 2)).then((ok) => {
          if (!ok) return;
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      {copied ? "Copied" : "Copy all"}
    </Button>
  );
}

export default function SessionDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  return (
    <Suspense fallback={<DetailSkeleton />}>
      {id.startsWith("sesn_") ? (
        <SessionWorkspace key={id} id={id} />
      ) : (
        <CanonicalSession key={id} id={id} />
      )}
    </Suspense>
  );
}

/**
 * A session's id carries the `sesn_` prefix, so only such an address mounts
 * the workspace at once. Any other waits for its session: an endpoint may
 * answer an alias with its row (sessions.go normalizeSessionID answers a
 * legacy `session_` address so), and the page then moves to the id the
 * session answers with, the query and hash kept, and mounts the workspace
 * only for that id: its trace, threads and writes key one id, and an alias
 * neither reads the event history nor opens a stream. The page moves only to a
 * `sesn_` id, which mounts the workspace at once, so two endpoints' aliases
 * answering each other cannot bounce it; any other answer mounts the workspace
 * on the answered id where it stands.
 */
function CanonicalSession({ id }: { id: string }) {
  const session = useSession(id);
  const router = useRouter();
  const queryClient = useQueryClient();
  const canonicalId =
    session.data &&
    session.data.id !== id &&
    session.data.id.startsWith("sesn_")
      ? session.data.id
      : null;
  const movedTo = useRef<string | null>(null);
  useEffect(() => {
    if (!canonicalId || movedTo.current === canonicalId) return;
    movedTo.current = canonicalId;
    queryClient.setQueryData(["session", canonicalId], session.data);
    router.replace(
      `${surfacePaths.sessions}/${encodeURIComponent(canonicalId)}${window.location.search}${window.location.hash}`,
    );
  }, [canonicalId, queryClient, router, session.data]);
  if (session.data && !canonicalId)
    return <SessionWorkspace id={session.data.id} />;
  if (session.error) return <ErrorState error={session.error} />;
  return <DetailSkeleton />;
}

function SessionWorkspace({ id }: { id: string }) {
  const approvals = useToolApprovals(id);
  const threads = useSessionThreads(id, 15_000);
  const threadsAvailable = !(
    threads.error instanceof PlatformError &&
    [404, 501].includes(threads.error.status)
  );
  const filters = useListFilters();
  const requestedInspector = filters.params.get("inspector");
  const inspectorValue =
    requestedInspector === "thread" && !threadsAvailable
      ? null
      : requestedInspector;
  const inspector: SessionInspectorTab | "closed" =
    inspectorValue === "closed"
      ? "closed"
      : (SESSION_INSPECTORS.find(([key]) => key === inspectorValue)?.[0] ??
        "session");
  const selectedId = filters.params.get("event");
  const setSelectedId = (
    value: string | null | ((current: string | null) => string | null),
  ) => {
    const event = typeof value === "function" ? value(selectedId) : value;
    filters.update({ event, ...(event ? { inspector: "events" } : {}) });
  };
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [tab, setTab] = useState<"transcript" | "debug">("transcript");
  const requestedThreadId = filters.params.get("thread") || null;
  const requestedThread = threads.data?.data.find(
    (thread) => thread.id === requestedThreadId,
  );
  const selectedThreadId =
    !threadsAvailable ||
    (threads.data &&
      (!requestedThread || requestedThread.parent_thread_id === null))
      ? null
      : requestedThreadId;
  const selectThread = (thread: string | null) => {
    const primary =
      threads.data?.data.find((item) => item.id === thread)
        ?.parent_thread_id === null;
    filters.update({
      thread: primary ? null : thread,
      event: null,
      inspector: "thread",
    });
  };
  const session = useSession(id, 15_000);
  // Keep the shared timeline and Session controls live while viewing a child.
  const sessionTrace = useSessionTrace(id);
  const childTrace = useSessionTrace(
    id,
    selectedThreadId ?? undefined,
    selectedThreadId !== null && !threads.isPending,
  );
  const { trace, connection } = selectedThreadId ? childTrace : sessionTrace;
  const threadNames = useMemo(
    () =>
      new Map(
        threads.data?.data.map((thread) => [thread.id, thread.agent.name]),
      ),
    [threads.data],
  );
  const eventThreads = useMemo(
    () =>
      new Map(trace.events.map((event) => [event.id, event.session_thread_id])),
    [trace.events],
  );

  const selectedThread = threads.data?.data.find(
    (thread) => thread.id === selectedThreadId,
  );
  // threads.go:threadScope serves the primary's events through the Session view.
  const inspectedThread = selectedThreadId
    ? selectedThread
    : threads.data?.data.find((thread) => thread.parent_thread_id === null);
  const parentThread = threads.data?.data.find(
    (thread) => thread.id === selectedThread?.parent_thread_id,
  );

  const status =
    session.data?.archived_at || session.data?.status === "terminated"
      ? session.data.status
      : (latestStatus(sessionTrace.trace) ?? session.data?.status);
  const running = status === "running";
  const ended =
    !!session.data?.archived_at ||
    status === "terminated" ||
    sessionTrace.trace.deleted;

  const pending = useMemo(
    () => pendingToolUses(trace.events, selectedThreadId === null),
    [selectedThreadId, trace.events],
  );
  const durations = useMemo(
    () => modelSpanDurations(trace.events),
    [trace.events],
  );
  const gaps = useMemo(() => idleGaps(trace.events), [trace.events]);
  const visible = useMemo(() => {
    const types = FILTERS.find((f) => f.key === filter)?.types;
    // A paired span start folds into its end row's duration; an unpaired one
    // (request still running, or its end never persisted) stays visible —
    // it is the only record that model work began (review finding, PR #28).
    const pairedStarts = new Set(
      trace.events
        .filter((e) => e.type === "span.model_request_end")
        .map((e) => e.model_request_start_id),
    );
    const events = trace.events.filter(
      (e) => e.type !== "span.model_request_start" || !pairedStarts.has(e.id),
    );
    return events.filter(
      (e) =>
        (!types || types.includes(e.type)) &&
        (!search ||
          eventSearchText(e).toLowerCase().includes(search.toLowerCase())),
    );
  }, [filter, search, trace.events]);
  const turns = useMemo(
    () => groupSessionTurns(trace.events, selectedThreadId !== null),
    [trace.events, selectedThreadId],
  );
  const visibleIds = useMemo(
    () => new Set(visible.map((e) => e.id)),
    [visible],
  );
  const selected = selectedId
    ? trace.events.find((e) => e.id === selectedId)
    : undefined;
  // Streaming previews are agent messages — visible under All and Messages.
  const visiblePreviews =
    filter === "all" || filter === "messages"
      ? [...trace.previews.values()].filter((preview) =>
          preview.parts.join("").toLowerCase().includes(search.toLowerCase()),
        )
      : [];

  if (session.error) return <ErrorState error={session.error} />;
  if (session.isPending || !session.data) {
    return <DetailSkeleton />;
  }
  const data = session.data;
  const actorFor = (event: SessionEvent) => {
    const threadId =
      event.session_thread_id ??
      eventThreads.get(event.tool_use_id ?? event.mcp_tool_use_id ?? "") ??
      selectedThreadId;
    return threadId ? (threadNames.get(threadId) ?? threadId) : data.agent.name;
  };
  const fromDeployment = filters.params.get("from_deployment");
  const fromRun = filters.params.get("from_run");
  const deploymentBack =
    fromDeployment && fromDeployment === data.deployment_id
      ? `${surfacePaths.deployments}/${encodeURIComponent(fromDeployment)}?${new URLSearchParams({ tab: "runs", ...(fromRun ? { run: fromRun } : {}) })}`
      : null;
  // Older wire-compatible deployments can serve sessions without Outcomes.
  // Presence of the projection is the side-effect-free capability signal: the
  // shared events endpoint has no narrower route that can be probed safely.
  const outcomesSupported = Array.isArray(data.outcome_evaluations);
  const outcomeEvaluations = outcomesSupported ? data.outcome_evaluations : [];

  return (
    <div className="flex h-[calc(100dvh-var(--console-header-height)-48px)] min-h-[480px] min-w-0 flex-col">
      <Breadcrumb
        parent={
          deploymentBack
            ? { href: deploymentBack, label: "Deployment runs" }
            : {
                href: sessionListHref(filters.params.get("from_sessions")),
                label: "Sessions",
              }
        }
        current={data.title || data.id}
      />
      <PageHeader
        title={data.title || data.id}
        className="flex-wrap pb-2"
        actions={
          <span className="flex items-center gap-2">
            {status && (
              <span data-testid="session-effective-status" data-status={status}>
                <StatusBadge status={status} />
              </span>
            )}
            <ArchivedBadge archivedAt={data.archived_at} />
            <SessionActions session={data} ended={ended} />
          </span>
        }
      />
      <SessionChips session={data} events={sessionTrace.trace.events} />

      <div className="relative flex min-h-0 flex-1 gap-3 pt-3">
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <SessionTimeline
            key={id}
            scopeId={id}
            events={sessionTrace.trace.events}
            threads={threads.data?.data}
            selectedThreadId={selectedThreadId}
            onSelectThread={selectThread}
            selectedId={selectedId}
            onSelect={(event) =>
              filters.update({ thread: null, event, inspector: "events" })
            }
            actions={
              <>
                <CopyAllButton events={sessionTrace.trace.events} />
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="Open session inspector"
                  aria-expanded={inspector !== "closed"}
                  onClick={() =>
                    filters.update({
                      inspector: inspector === "closed" ? null : "closed",
                    })
                  }
                >
                  <PanelRight /> Inspector
                </Button>
              </>
            }
          >
            <Input
              aria-label="Find in transcript"
              placeholder="Find in transcript"
              className="h-8 w-56 max-w-full"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </SessionTimeline>
          {selectedThreadId && (
            <div
              className="flex flex-wrap items-center justify-between gap-2 border-b pb-2 text-sm"
              data-viewing-thread-id={selectedThreadId}
            >
              <span>
                Viewing{" "}
                {selectedThread?.agent.name ??
                  (threads.isPending ? "thread…" : "unavailable thread")}
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => selectThread(parentThread?.id ?? null)}
              >
                Parent thread
              </Button>
            </div>
          )}
          <div className="min-h-0 flex-1 overflow-y-auto">
            {!selectedThreadId && !ended && (
              <ApprovalBanner
                pending={pending.filter(
                  (tool) =>
                    tab === "debug" ||
                    !visible.some((event) => event.id === tool.id),
                )}
                approvals={approvals}
              />
            )}

            <DetailSection title="Events">
              {/* Derived trace state, machine-readable (see .harness/rules/ui-evidence.md): which tab
            and filter are active, and how much of the log they leave visible.
            e2e reads these instead of the rendered strings.

            Both values are read off the *active* tab, not off state alone.
            Debug renders `trace.events` whole and hides the filter chips, so
            the retained `filter` applies to nothing there — reporting it (or
            the transcript's count) would have the attribute contradict the
            rendered surface, the one failure this convention exists to
            prevent. `data-filter` is therefore absent in Debug, on the same
            rule as `tokenAttr`: say nothing rather than something untrue. */}
              <div
                className="flex flex-wrap items-center gap-1.5 pb-3"
                data-testid="events-toolbar"
                data-tab={tab}
                data-filter={tab === "transcript" ? filter : undefined}
                data-visible-events={
                  tab === "debug"
                    ? trace.events.length
                    : visible.length + visiblePreviews.length
                }
                data-total-events={trace.events.length}
              >
                <div className="flex items-center rounded-lg border p-0.5">
                  {(
                    [
                      ["transcript", "Transcript"],
                      ["debug", "Debug"],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      aria-pressed={tab === key}
                      onClick={() => setTab(key)}
                      className={cn(
                        "h-6 rounded-md px-2.5 text-compact",
                        tab === key
                          ? "bg-secondary font-medium"
                          : "text-muted-foreground hover:bg-secondary/50",
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {tab === "transcript" &&
                  FILTERS.map(({ key, label }) => (
                    <button
                      key={key}
                      onClick={() => setFilter(key)}
                      className={cn(
                        "h-7 rounded-full border px-3 text-compact",
                        filter === key
                          ? "border-transparent bg-primary text-primary-foreground"
                          : "text-muted-foreground hover:bg-secondary",
                      )}
                    >
                      {label}
                    </button>
                  ))}
                <Badge
                  data-testid="stream-state"
                  data-state={connection}
                  variant="outline"
                  className={cn(
                    "ml-2 font-normal",
                    connection === "live" &&
                      "text-emerald-700 dark:text-emerald-400",
                    connection === "reconnecting" &&
                      "text-amber-700 dark:text-amber-300",
                  )}
                >
                  {CONNECTION_LABEL[connection]}
                </Badge>
              </div>
              {tab === "debug" ? (
                trace.events.length === 0 ? (
                  connection === "connecting" ? (
                    <ListSkeleton rows={4} />
                  ) : (
                    <EmptyState title="No events" />
                  )
                ) : (
                  <div>
                    {trace.events.map((e) => (
                      <DebugRow key={e.id} event={e} />
                    ))}
                  </div>
                )
              ) : visible.length === 0 && visiblePreviews.length === 0 ? (
                connection === "connecting" ? (
                  <ListSkeleton rows={4} />
                ) : (
                  <EmptyState title="No events" />
                )
              ) : (
                <div className="mx-auto w-full min-w-0 max-w-[720px]">
                  <div>
                    {turns.map((turn) => (
                      <TurnContents
                        key={turn.id}
                        turn={turn}
                        visible={visibleIds}
                        expand={filter !== "all" || !!search}
                        selectedId={selectedId}
                        renderEvent={(e) => (
                          <Fragment key={e.id}>
                            <TranscriptCard
                              event={e}
                              offset={offsetLabel(
                                data.created_at,
                                e.processed_at,
                              )}
                              durationMs={durations.get(e.id)}
                              selected={e.id === selectedId}
                              actor={actorFor(e)}
                              onSelectThread={selectThread}
                              threadNames={threadNames}
                              approval={
                                !ended &&
                                !trace.deleted &&
                                pending.some((tool) => tool.id === e.id) ? (
                                  selectedThreadId ? (
                                    <p
                                      className="text-xs text-muted-foreground"
                                      data-approval-state={
                                        approvals.states[e.id]?.status ??
                                        "required"
                                      }
                                    >
                                      {approvals.states[e.id]?.status ===
                                      "success"
                                        ? "Confirmation sent"
                                        : "Requires approval"}
                                    </p>
                                  ) : (
                                    <ApprovalBanner
                                      inline
                                      pending={[e]}
                                      approvals={approvals}
                                    />
                                  )
                                ) : undefined
                              }
                              onSelect={() =>
                                setSelectedId((current) =>
                                  current === e.id ? null : e.id,
                                )
                              }
                            />
                            {gaps.has(e.id) && (
                              <IdleBand ms={gaps.get(e.id)!} />
                            )}
                          </Fragment>
                        )}
                      />
                    ))}
                    {visiblePreviews.map((preview) => (
                      <StreamingPreview
                        key={preview.id}
                        preview={preview}
                        actor={selectedThread?.agent.name ?? data.agent.name}
                      />
                    ))}
                  </div>
                </div>
              )}
            </DetailSection>
          </div>

          <div className="mx-auto w-full max-w-[720px]">
            {ended ? (
              <p
                role="status"
                className="rounded-lg bg-secondary p-3 text-center text-sm text-muted-foreground"
              >
                {sessionTrace.trace.deleted
                  ? "The session was deleted."
                  : "The session has terminated."}
              </p>
            ) : (
              <Composer
                sessionId={id}
                running={running}
                threadId={selectedThreadId ?? undefined}
                threadName={selectedThread?.agent.name}
              />
            )}
          </div>
        </div>
        {inspector !== "closed" && (
          <SessionWorkspacePanel
            tab={inspector}
            threadsAvailable={threadsAvailable}
            onTab={(value) =>
              filters.update({ inspector: value === "session" ? null : value })
            }
            onClose={() => filters.update({ inspector: "closed" })}
          >
            {inspector === "session" && (
              <div className="space-y-5">
                <SessionOverview session={data} status={status} />{" "}
                {!selectedThreadId && outcomesSupported && (
                  <SessionOutcomes
                    sessionId={id}
                    outcomes={outcomeEvaluations}
                    disabled={ended || trace.deleted}
                  />
                )}
              </div>
            )}
            {inspector === "resources" && <SessionResources session={data} />}
            {inspector === "thread" && (
              <>
                <SessionThreads
                  threads={threads.data?.data ?? []}
                  error={threads.error}
                  loading={threads.isPending}
                  selectedId={selectedThreadId}
                  onSelect={selectThread}
                />
                {inspectedThread && (
                  <SessionThreadPreview
                    thread={inspectedThread}
                    sessionBudget={data.budget}
                    parent={parentThread}
                    onSelectThread={selectThread}
                    events={trace.events}
                    onSelectEvent={setSelectedId}
                  />
                )}
              </>
            )}
            {inspector === "tools" && (
              <SessionToolIndex
                agent={selectedThread?.agent ?? data.agent}
                turns={turns}
                onSelect={setSelectedId}
              />
            )}
            {inspector === "events" && (
              <div className="space-y-4">
                <SessionEventIndex
                  events={trace.events}
                  selectedId={selectedId}
                  onSelect={setSelectedId}
                />
                {selected && (
                  <EventDetailPanel
                    event={selected}
                    approvalPending={pending.some(
                      (tool) => tool.id === selected.id,
                    )}
                    offset={offsetLabel(data.created_at, selected.processed_at)}
                    durationMs={durations.get(selected.id)}
                    onClose={() => setSelectedId(null)}
                  />
                )}
                {selectedId && !selected && (
                  <p className="text-sm text-muted-foreground">
                    No loaded event matches this ID.
                  </p>
                )}
              </div>
            )}
          </SessionWorkspacePanel>
        )}
      </div>
    </div>
  );
}
