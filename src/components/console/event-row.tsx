"use client";

import { EventTypeName } from "./event-type-name";
import { SyntaxCode } from "./syntax-code";
import { useState, type ReactNode } from "react";
import { Check, Copy, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn, tokenAttr } from "@/lib/utils";
import { copyText } from "@/lib/copy-text";
import type { SessionEvent } from "@/lib/platform/types";
import type { PreviewState } from "@/lib/session-trace/store";
import { Time, WARNING_BOX } from "@/components/console/bits";
import { JsonBlock } from "@/components/console/detail";
import { ToolUseSource } from "@/components/console/tool-use-source";
import { durationLabel } from "@/lib/session-trace/timing";
import {
  isKnownEventType,
  summaryOf,
  tokensLine,
} from "@/lib/session-trace/summary";

function TypeBadge({ type }: { type: string }) {
  const domain = type.split(".")[0];
  return (
    <Badge
      variant="outline"
      className={cn(
        "shrink-0 font-mono text-fine font-normal",
        domain === "agent" && "bg-secondary",
        domain === "session" && "text-muted-foreground",
        domain === "span" && "border-dashed text-muted-foreground",
      )}
    >
      <EventTypeName type={type} />
    </Badge>
  );
}

function MetaColumn({
  offset,
  durationMs,
}: {
  offset?: string | null;
  durationMs?: number;
}) {
  if (!offset && durationMs === undefined) return null;
  return (
    <div className="shrink-0 self-start text-right text-[0.75rem] tabular-nums text-muted-foreground">
      {durationMs !== undefined && (
        <span title="model request duration" data-duration-ms={durationMs}>
          {durationLabel(durationMs)}
        </span>
      )}
      {durationMs !== undefined && offset && " · "}
      {offset && <span title="since session creation">{offset}</span>}
    </div>
  );
}

/**
 * Machine-readable token counters for the surfaces that also render them as a
 * formatted string (the `data-*` state convention — see .harness/rules/ui-evidence.md). Absent
 * when the event carries no usage, so `[data-input-tokens]` selects exactly
 * the rows that have one.
 */
function usageAttrs(event: SessionEvent) {
  const usage = event.model_usage ?? event.usage;
  if (!usage) return undefined;
  return {
    "data-input-tokens": tokenAttr(usage.input_tokens),
    "data-output-tokens": tokenAttr(usage.output_tokens),
    "data-cache-read-tokens": tokenAttr(usage.cache_read_input_tokens),
  };
}

/**
 * One-line transcript row (plan 03 slice 3): type badge, single-line
 * summary, right-aligned timing. Clicking opens the detail panel — the
 * full content lives there, never clamped away.
 */
export function TranscriptRow({
  event,
  offset,
  durationMs,
  selected,
  approvalPending = false,
  onSelect,
}: {
  event: SessionEvent;
  offset?: string | null;
  durationMs?: number;
  selected?: boolean;
  approvalPending?: boolean;
  onSelect?: () => void;
}) {
  const summary = summaryOf(event);
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-expanded={selected}
      data-testid="event-row"
      data-event-type={event.type}
      {...usageAttrs(event)}
      className={cn(
        "flex w-full items-center gap-3 border-b px-1 py-2.5 text-left last:border-b-0 hover:bg-secondary/40",
        selected && "bg-secondary/60",
      )}
    >
      <div className="w-36 shrink-0 text-[0.75rem] text-muted-foreground">
        <Time iso={event.processed_at} />
      </div>
      <div className="w-52 shrink-0">
        <TypeBadge type={event.type} />
      </div>
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <span
          className={cn(
            "truncate text-compact",
            event.type === "agent.thinking" && "italic text-muted-foreground",
            !isKnownEventType(event.type) &&
              "font-mono text-[0.75rem] text-muted-foreground",
          )}
          data-testid={
            isKnownEventType(event.type) ? undefined : "unknown-event-payload"
          }
        >
          {summary}
        </span>
        {event.session_thread_id && (
          <Badge
            variant="outline"
            className="shrink-0 font-mono text-fine font-normal text-muted-foreground"
            title={event.session_thread_id}
          >
            {event.agent_name ?? event.session_thread_id}
          </Badge>
        )}
        {approvalPending && (
          <Badge className={cn("shrink-0", WARNING_BOX)} variant="outline">
            needs approval
          </Badge>
        )}
        {event.is_error === true && (
          <Badge variant="outline" className="shrink-0 text-destructive">
            error
          </Badge>
        )}
      </div>
      <MetaColumn offset={offset} durationMs={durationMs} />
    </button>
  );
}

/** The same message shell while the final, inspectable event is still in flight. */
export function StreamingPreview({
  preview,
  actor,
}: {
  preview: PreviewState;
  actor: string;
}) {
  const thinking = preview.type === "agent.thinking";
  return (
    <article
      data-testid="preview-row"
      data-event-id={preview.id}
      data-event-type={preview.type}
      data-streaming="true"
      className="min-w-0 py-1.5"
    >
      <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span
          data-event-actor={actor}
          className="rounded bg-secondary px-1.5 py-0.5 text-foreground"
        >
          {actor}
        </span>
        {!thinking && <span>Responding…</span>}
      </div>
      <div className="overflow-hidden rounded-xl border bg-card p-3 text-sm">
        {thinking ? (
          <p className="animate-pulse italic text-muted-foreground">
            Thinking…
          </p>
        ) : (
          <p className="transcript-prose whitespace-pre-wrap">
            {preview.parts.join("")}
            <span aria-hidden="true" className="animate-pulse">
              ▍
            </span>
          </p>
        )}
      </div>
    </article>
  );
}

/** Readable message/tool cards keep inspection separate from approval buttons. */
export function TranscriptCard({
  event,
  actor,
  selected,
  offset,
  durationMs,
  onSelect,
  approval,
  onSelectThread,
  threadNames,
}: {
  event: SessionEvent;
  actor: string;
  selected?: boolean;
  offset?: string | null;
  durationMs?: number;
  onSelect: () => void;
  approval?: ReactNode;
  onSelectThread?: (id: string) => void;
  threadNames?: Map<string, string>;
}) {
  const content =
    typeof event.content === "string"
      ? [{ type: "text", text: event.content }]
      : event.content;
  const received = event.type === "agent.thread_message_received";
  const threadMessage = received || event.type === "agent.thread_message_sent";
  const peerId = received
    ? event.from_session_thread_id
    : event.to_session_thread_id;
  const peerName = received ? event.from_agent_name : event.to_agent_name;
  const peerLabel =
    typeof peerId === "string"
      ? (threadNames?.get(peerId) ??
        (typeof peerName === "string" ? peerName : peerId))
      : undefined;
  const message =
    threadMessage ||
    event.type === "user.message" ||
    event.type === "agent.message";
  const toolUse =
    event.type === "agent.tool_use" ||
    event.type === "agent.mcp_tool_use" ||
    event.type === "agent.custom_tool_use";
  const tool =
    toolUse || event.input !== undefined || event.type.includes("tool_result");
  const conversational = message || tool || event.type === "agent.thinking";
  if (!conversational) {
    return (
      <button
        type="button"
        onClick={onSelect}
        aria-expanded={selected}
        data-testid="event-row"
        data-event-type={event.type}
        data-event-id={event.id}
        {...usageAttrs(event)}
        className={cn(
          "flex w-full flex-wrap items-center gap-2 rounded-md px-2 py-2 text-left text-xs text-muted-foreground hover:bg-secondary",
          selected && "bg-secondary",
        )}
      >
        <TypeBadge type={event.type} />
        <span
          className="min-w-0 flex-1 break-words"
          data-testid={
            isKnownEventType(event.type) ? undefined : "unknown-event-payload"
          }
        >
          {summaryOf(event)}
        </span>
        <MetaColumn offset={offset} durationMs={durationMs} />
      </button>
    );
  }
  const input = event.input;
  const command =
    event.type === "agent.tool_use" &&
    event.name === "bash" &&
    typeof input === "object" &&
    input !== null &&
    "command" in input &&
    typeof input.command === "string" &&
    Object.keys(input).length === 1
      ? input.command
      : undefined;
  const displayActor = event.type.startsWith("user.")
    ? "User"
    : received
      ? (peerLabel ?? actor)
      : (event.agent_name ?? actor);
  return (
    <article
      data-testid="event-row"
      data-event-type={event.type}
      data-event-id={event.id}
      {...usageAttrs(event)}
      className="min-w-0 py-1.5"
    >
      <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span
          data-event-actor={displayActor}
          className={cn(
            "rounded px-1.5 py-0.5 text-foreground",
            event.type.startsWith("user.")
              ? "bg-event-user/10 text-event-user"
              : event.type.startsWith("agent.")
                ? "bg-link/10 text-link"
                : "bg-secondary",
          )}
        >
          {displayActor}
        </span>
        {threadMessage && typeof peerId === "string" && onSelectThread && (
          <button
            className="rounded-sm hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => onSelectThread(peerId)}
          >
            {received ? "From" : "To"} {peerLabel}
          </button>
        )}
        <Time iso={event.processed_at} />
        <MetaColumn offset={offset} durationMs={durationMs} />
      </div>
      <div
        className={cn(
          "overflow-hidden rounded-xl border bg-card",
          selected && "ring-1 ring-ring",
        )}
      >
        <button
          type="button"
          onClick={onSelect}
          aria-expanded={selected}
          className="block w-full space-y-2 p-3 text-left text-sm hover:bg-secondary/30"
        >
          <span
            className={cn(
              "block break-all font-mono text-xs text-muted-foreground",
              message && "sr-only",
            )}
          >
            <EventTypeName type={event.type} />
          </span>
          {event.name !== undefined && (
            <span className="block break-all font-medium">{event.name}</span>
          )}
          {toolUse && (
            <span className="block break-all text-xs text-muted-foreground">
              <ToolUseSource event={event} />
            </span>
          )}
          {(toolUse || input !== undefined) && (
            <span className="block whitespace-pre-wrap break-all rounded-md bg-secondary p-2 font-mono text-xs">
              {command !== undefined
                ? "$ " + command
                : input === undefined
                  ? "Input unavailable"
                  : JSON.stringify(input, null, 2)}
            </span>
          )}
          {content?.map((block, index) => (
            <span
              key={index}
              className={cn(
                "block whitespace-pre-wrap break-words",
                !tool && block.type === "text" && "transcript-prose",
                tool && "rounded-md bg-secondary p-2 font-mono text-xs",
                event.is_error === true && "bg-destructive/10 text-destructive",
              )}
            >
              {block.type === "text"
                ? (block.text ?? "")
                : JSON.stringify(block, null, 2)}
            </span>
          ))}
          {!content?.length && !toolUse && input === undefined && (
            <span
              className={cn(
                "block whitespace-pre-wrap break-words",
                !tool && "transcript-prose",
              )}
              data-testid={
                isKnownEventType(event.type)
                  ? undefined
                  : "unknown-event-payload"
              }
            >
              {summaryOf(event)}
            </span>
          )}
          {event.is_error === true && (
            <span className="block text-xs text-destructive">error</span>
          )}
        </button>
        {approval && <div className="px-3 pb-3">{approval}</div>}
      </div>
    </article>
  );
}

/** Debug view: every event verbatim — the wire is the truth. */
export function DebugRow({ event }: { event: SessionEvent }) {
  return (
    <div
      className="border-b py-2.5 last:border-b-0"
      data-testid="debug-row"
      data-event-type={event.type}
    >
      <div className="flex items-center gap-3">
        <div className="w-36 shrink-0 text-[0.75rem] text-muted-foreground">
          <Time iso={event.processed_at} />
        </div>
        <TypeBadge type={event.type} />
      </div>
      <pre className="mt-1.5 overflow-x-auto rounded-md border bg-card p-2 font-mono text-[0.75rem] leading-relaxed">
        <SyntaxCode language="json">
          {JSON.stringify(event, null, 2)}
        </SyntaxCode>
      </pre>
    </div>
  );
}

function CopyJsonButton({ value }: { value: unknown }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="ghost"
      size="sm"
      className="h-7 text-muted-foreground"
      onClick={() => {
        void copyText(JSON.stringify(value, null, 2)).then((ok) => {
          if (!ok) return;
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      {copied ? "Copied" : "Copy JSON"}
    </Button>
  );
}

/**
 * Master-detail panel: the selected event in full — content blocks
 * untruncated and scrollable, tool input as JSON, the raw event verbatim.
 */
export function EventDetailPanel({
  event,
  offset,
  durationMs,
  approvalPending = false,
  onClose,
}: {
  event: SessionEvent;
  offset?: string | null;
  durationMs?: number;
  approvalPending?: boolean;
  onClose: () => void;
}) {
  const content =
    typeof event.content === "string"
      ? [{ type: "text", text: event.content }]
      : event.content;
  const tokens = tokensLine(event);
  const summary = summaryOf(event);
  return (
    <aside
      data-testid="event-detail"
      data-event-id={event.id}
      data-event-type={event.type}
      {...usageAttrs(event)}
      aria-label="Event details"
      className="sticky top-4 max-h-[75vh] self-start overflow-y-auto rounded-lg border bg-card p-4"
    >
      <div className="flex flex-wrap items-center gap-2 pb-3">
        <TypeBadge type={event.type} />
        <span className="whitespace-nowrap text-[0.75rem] text-muted-foreground">
          <Time iso={event.processed_at} />
        </span>
        <MetaColumn offset={offset} durationMs={durationMs} />
        <span className="ml-auto flex items-center gap-1">
          <CopyJsonButton value={event} />
          <Button
            variant="ghost"
            size="sm"
            className="h-7 w-7 p-0 text-muted-foreground"
            aria-label="Close event details"
            onClick={onClose}
          >
            <X className="size-4" />
          </Button>
        </span>
      </div>
      {approvalPending && (
        <Badge className={cn("mb-2", WARNING_BOX)} variant="outline">
          needs approval
        </Badge>
      )}
      {event.is_error === true && (
        <Badge variant="outline" className="mb-2 ml-1 text-destructive">
          error
        </Badge>
      )}
      {event.name !== undefined && (
        <p className="pb-2 font-mono text-compact">{String(event.name)}</p>
      )}
      {content?.map((block, index) =>
        block.type === "text" ? (
          <pre
            key={index}
            className="mb-2 whitespace-pre-wrap rounded-md border bg-background p-2.5 font-sans text-compact"
          >
            {block.text ?? ""}
          </pre>
        ) : (
          <div key={index} className="mb-2">
            <p className="pb-1 text-[0.75rem] text-muted-foreground">
              [{block.type}]
            </p>
            <JsonBlock value={block} />
          </div>
        ),
      )}
      {event.input !== undefined && (
        <section className="pb-2">
          <h3 className="pb-1 text-[0.75rem] font-medium text-muted-foreground">
            Input
          </h3>
          <JsonBlock value={event.input} />
        </section>
      )}
      {tokens && (
        <p className="pb-2 text-compact text-muted-foreground">{tokens}</p>
      )}
      {!content && event.input === undefined && !tokens && summary && (
        <p className="pb-2 text-compact">{summary}</p>
      )}
      <details>
        <summary className="cursor-pointer text-[0.75rem] text-muted-foreground">
          Raw event
        </summary>
        <div className="pt-1.5">
          <JsonBlock value={event} />
        </div>
      </details>
    </aside>
  );
}

/** Full-width divider making a real idle interval visible in the story. */
export function IdleBand({ ms }: { ms: number }) {
  return (
    <div
      className="flex items-center justify-center gap-2 border-b py-1.5 text-[0.75rem] text-muted-foreground last:border-b-0"
      data-testid="idle-band"
      data-idle-ms={ms}
    >
      Session idle · {durationLabel(ms)}
    </div>
  );
}
