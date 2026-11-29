"use client";

import { latestStatus } from "@/lib/session-trace/store";
import { useSessionTrace } from "@/lib/session-trace/use-session-trace";
import { SessionTurnPreview } from "./session-turn-preview";
import { SessionBudget, SessionCost } from "./session-cost";
import { surfacePaths } from "@/lib/routes";
import { useState, type ComponentProps } from "react";
import Link from "@/components/shell/workspace-navigation";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ResourceInspector } from "./resource-inspector";
import { SessionActions } from "./session-actions";
import {
  ArchivedBadge,
  DetailSkeleton,
  ErrorState,
  IdCode,
  ListSkeleton,
  StatusBadge,
  Time,
} from "./bits";
import { Field, JsonBlock } from "./detail";
import {
  useEnvironment,
  useFile,
  useRecentSessionEvents,
  useSession,
  useVault,
} from "@/lib/platform/queries";
import {
  activeTimeLabel,
  lastSessionActivity,
  SessionTokenSummary,
} from "./session-metrics";
import type { DeploymentRun } from "@/lib/platform/types";
import { sessionDetailHref } from "@/lib/session-directory-navigation";
import {
  DeploymentRunDetails,
  deploymentRunSessionHref,
} from "./deployment-run-details";

export function SessionInspector({
  listQuery,
  ...props
}: Omit<ComponentProps<typeof ResourceInspector>, "kind" | "children"> & {
  listQuery?: string;
}) {
  return (
    <ResourceInspector {...props} kind="session">
      <SessionSummary
        key={props.id}
        id={props.id}
        onDeleted={props.onClose}
        listQuery={listQuery}
      />
    </ResourceInspector>
  );
}

function EnvironmentLink({ id }: { id: string }) {
  const query = useEnvironment(id);
  return (
    <Link
      className="hover:underline"
      href={`${surfacePaths.environments}/${encodeURIComponent(id)}`}
    >
      {query.data?.name ?? <IdCode id={id} />}
    </Link>
  );
}

function VaultLink({ id }: { id: string }) {
  const query = useVault(id);
  return (
    <Link
      className="block hover:underline"
      href={`${surfacePaths.vaults}/${encodeURIComponent(id)}`}
    >
      {query.data?.display_name ?? <IdCode id={id} />}
    </Link>
  );
}

/**
 * A mounted file names the session's own copy (platform #578), which the Files
 * list never carries, so the link opens the session's Resources, where it is.
 * The reference links to its Files page with the copy preselected
 * (console-141 frame 47); ours has no such file inspector.
 */
function FileLink({ id, sessionHref }: { id: string; sessionHref: string }) {
  const query = useFile(id);
  return (
    <Link
      href={`${sessionHref}${sessionHref.includes("?") ? "&" : "?"}inspector=resources`}
      className="break-all hover:underline"
    >
      {query.data?.filename ?? <IdCode id={id} />}
    </Link>
  );
}

export function SessionSummary({
  id,
  onDeleted,
  run,
  listQuery,
}: {
  id: string;
  onDeleted: () => void;
  run?: DeploymentRun;
  listQuery?: string;
}) {
  const query = useSession(id, 5000);
  const [api, setApi] = useState(false);
  const recent = useRecentSessionEvents(id, api && !!query.data);
  const sessionTrace = useSessionTrace(
    id,
    undefined,
    !!query.data && !api,
    !!query.data &&
      !query.data.archived_at &&
      query.data.status !== "terminated",
  );
  if (query.error && !query.data)
    return (
      <div className="space-y-4 overflow-y-auto">
        {run && <DeploymentRunDetails run={run} includeApi />}
        <ErrorState error={query.error} />
      </div>
    );
  if (!query.data) return <DetailSkeleton />;
  const session = query.data;
  const active = activeTimeLabel(session.usage?.active_seconds);
  const href = run
    ? deploymentRunSessionHref(run)
    : sessionDetailHref(session.id, listQuery);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 pb-4">
        <h2
          className="min-w-0 flex-1 truncate font-medium"
          title={session.title || "Untitled"}
        >
          {session.title || "Untitled"}
        </h2>
        <Button size="sm" variant="outline" render={<Link href={href} />}>
          Open <ArrowRight className="size-3.5" />
        </Button>
        <SessionActions
          session={session}
          onDeleted={onDeleted}
          ended={
            sessionTrace.trace.deleted ||
            latestStatus(sessionTrace.trace) === "terminated"
          }
          compact
        />
      </div>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto pb-4">
        {query.error && <ErrorState error={query.error} />}
        {api ? (
          <>
            {run && (
              <section>
                <h3 className="mb-2 break-all font-mono text-xs">
                  GET /v1/deployment_runs/{run.id}
                </h3>
                <JsonBlock value={run} />
              </section>
            )}
            <section>
              <h3 className="mb-2 break-all font-mono text-xs">
                GET /v1/sessions/{session.id}
              </h3>
              <JsonBlock value={session} />
            </section>
            <section>
              <h3 className="mb-2 break-all font-mono text-xs">
                GET /v1/sessions/{session.id}/events?order=desc&amp;limit=40
              </h3>
              {recent.error && <ErrorState error={recent.error} />}
              {recent.data && <JsonBlock value={recent.data} />}
              {recent.isPending && <ListSkeleton />}
            </section>
          </>
        ) : (
          <>
            <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-y-2 text-sm">
              <Field label="Status">
                <StatusBadge status={session.status} />{" "}
                <ArchivedBadge archivedAt={session.archived_at} />
              </Field>
              <Field label="Agent">
                <Link
                  className="hover:underline"
                  href={
                    `${surfacePaths.agents}/${encodeURIComponent(session.agent.id)}` +
                    "?version=" +
                    session.agent.version
                  }
                >
                  {session.agent.name} ·{" "}
                  <span data-agent-version={session.agent.version}>
                    v{session.agent.version}
                  </span>
                </Link>
              </Field>
              <Field label="Environment">
                <EnvironmentLink id={session.environment_id} />
              </Field>
              <Field label="Created">
                <Time iso={session.created_at} />
              </Field>
              {session.archived_at && (
                <Field label="Archived">
                  <Time iso={session.archived_at} />
                </Field>
              )}
              <Field label="Last activity">
                <Time
                  iso={lastSessionActivity(session, sessionTrace.trace.events)}
                />
              </Field>
              {active && (
                <Field label="Active time">
                  <span data-active-seconds={session.usage.active_seconds}>
                    {active}
                  </span>
                </Field>
              )}
              <Field label="Tokens">
                <SessionTokenSummary usage={session.usage} />
              </Field>
              <Field label="Cost">
                <SessionCost cost={session.usage?.list_cost} />
              </Field>
              <Field label="Budget">
                <SessionBudget budget={session.budget} />
              </Field>
              <Field label="Resources">
                {session.resources.length ? (
                  <ul className="space-y-2">
                    {session.resources.map((resource) => (
                      <li
                        key={
                          resource.type === "memory_store"
                            ? resource.memory_store_id
                            : resource.id
                        }
                        data-resource-type={resource.type}
                      >
                        {resource.type === "memory_store" ? (
                          <Link
                            className="hover:underline"
                            href={`${surfacePaths["memory-stores"]}/${encodeURIComponent(resource.memory_store_id)}`}
                          >
                            {resource.name}
                          </Link>
                        ) : resource.type === "github_repository" ? (
                          <span className="break-all">{resource.url}</span>
                        ) : (
                          <FileLink id={resource.file_id} sessionHref={href} />
                        )}
                        <div className="break-all font-mono text-xs text-muted-foreground">
                          {resource.mount_path}
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  "—"
                )}
              </Field>
              <Field label="Vaults">
                {session.vault_ids.length
                  ? session.vault_ids.map((vault) => (
                      <VaultLink key={vault} id={vault} />
                    ))
                  : "—"}
              </Field>
              {session.deployment_id && (
                <Field label="Deployment">
                  <Link
                    className="hover:underline"
                    href={`${surfacePaths.deployments}/${encodeURIComponent(session.deployment_id)}`}
                  >
                    <IdCode id={session.deployment_id} />
                  </Link>
                </Field>
              )}
            </dl>
            {run && <DeploymentRunDetails run={run} />}
            <SessionTurnPreview
              session={session}
              href={href}
              sessionTrace={sessionTrace}
            />
          </>
        )}
      </div>
      <div className="flex justify-end gap-1 pt-2">
        <Button
          size="sm"
          variant={api ? "ghost" : "secondary"}
          aria-pressed={!api}
          onClick={() => setApi(false)}
        >
          Rendered
        </Button>
        <Button
          size="sm"
          variant={api ? "secondary" : "ghost"}
          aria-pressed={api}
          onClick={() => setApi(true)}
        >
          API
        </Button>
      </div>
    </div>
  );
}
