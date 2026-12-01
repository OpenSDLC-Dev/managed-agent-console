"use client";

import { SyntaxCode } from "./syntax-code";
import { useState } from "react";
import { MoreHorizontal } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { WARNING_BOX } from "@/components/console/bits";
import { ToolUseSource } from "@/components/console/tool-use-source";
import { useSendEvents } from "@/lib/platform/queries";
import type { SessionEvent } from "@/lib/platform/types";

type ConfirmationState = {
  status: "pending" | "success" | "error";
  error?: unknown;
};

/** Keep acknowledgements for the workspace lifetime: filtering can remount a card before SSE catches up. */
export function useToolApprovals(sessionId: string) {
  const send = useSendEvents(sessionId);
  const [states, setStates] = useState<Record<string, ConfirmationState>>({});
  const confirm = (id: string, event: object) => {
    setStates((current) => ({ ...current, [id]: { status: "pending" } }));
    void send.mutateAsync([event]).then(
      () =>
        setStates((current) => ({ ...current, [id]: { status: "success" } })),
      (error: unknown) =>
        setStates((current) => ({
          ...current,
          [id]: { status: "error", error },
        })),
    );
  };
  return { states, confirm };
}

function PendingTool({
  event,
  approvals,
  compact = false,
}: {
  event: SessionEvent;
  approvals: ReturnType<typeof useToolApprovals>;
  compact?: boolean;
}) {
  const [denying, setDenying] = useState(false);
  const [denyMessage, setDenyMessage] = useState("");
  const state = approvals.states[event.id];
  const submitted = state?.status === "pending" || state?.status === "success";

  const confirm = (result: "allow" | "deny") =>
    approvals.confirm(event.id, {
      type: "user.tool_confirmation",
      tool_use_id: event.id,
      result,
      // api/events.go resolves the owning thread from tool_use_id.
      ...(result === "deny" && denying && denyMessage
        ? { deny_message: denyMessage }
        : {}),
    });

  return (
    <li className="flex flex-wrap items-center gap-2 text-compact">
      {/* The transcript card shows the same call above its inline controls. */}
      {!compact && (
        <div className="w-full min-w-0 space-y-2">
          <div className="flex flex-wrap items-baseline gap-x-2 break-all">
            <span className="font-mono">{event.name}</span>
            <span className="text-xs text-muted-foreground">
              <ToolUseSource event={event} />
            </span>
          </div>
          <pre className="whitespace-pre-wrap break-all rounded-md bg-secondary p-2 font-mono text-xs">
            {event.input === undefined ? (
              "Input unavailable"
            ) : (
              <SyntaxCode language="json">
                {JSON.stringify(event.input, null, 2)}
              </SyntaxCode>
            )}
          </pre>
        </div>
      )}
      {denying ? (
        <span className="flex w-full flex-wrap items-center gap-1.5 sm:w-auto">
          <Input
            aria-label="Deny reason"
            autoFocus
            disabled={submitted}
            value={denyMessage}
            onChange={(e) => setDenyMessage(e.target.value)}
            placeholder="Reason (optional)"
            className="h-7 min-w-0 flex-1 bg-background text-compact sm:w-56"
          />
          <Button
            size="sm"
            variant="destructive"
            className="h-7"
            disabled={submitted}
            onClick={() => confirm("deny")}
          >
            Deny
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-7"
            disabled={submitted}
            onClick={() => {
              setDenying(false);
              setDenyMessage("");
            }}
          >
            Cancel
          </Button>
        </span>
      ) : (
        <span className="flex items-center gap-1.5">
          <Button
            size="sm"
            className="h-7"
            disabled={submitted}
            onClick={() => confirm("allow")}
          >
            Approve
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-7"
            disabled={submitted}
            onClick={() => confirm("deny")}
          >
            Deny
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  size="icon"
                  variant="ghost"
                  className="size-7"
                  aria-label="Approval options"
                  disabled={submitted}
                />
              }
            >
              <MoreHorizontal className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => setDenying(true)}>
                Deny with reason…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
      )}
      {state?.status === "success" && (
        <span role="status" className="w-full text-muted-foreground">
          Confirmation sent
        </span>
      )}
      {state?.status === "error" && (
        <span role="alert" className="w-full text-destructive">
          {state.error instanceof Error ? state.error.message : "failed"}
        </span>
      )}
    </li>
  );
}

export function ApprovalBanner({
  pending,
  approvals,
  inline = false,
}: {
  pending: SessionEvent[];
  approvals: ReturnType<typeof useToolApprovals>;
  inline?: boolean;
}) {
  if (pending.length === 0) return null;
  return (
    <div
      data-testid="approval-banner"
      data-pending-count={pending.length}
      className={
        inline ? undefined : cn("mb-6 rounded-lg border p-4", WARNING_BOX)
      }
    >
      <p className={inline ? "sr-only" : "text-sm font-medium"}>
        Waiting on {pending.length} tool approval
        {pending.length === 1 ? "" : "s"}
      </p>
      <ul className={inline ? "space-y-2" : "mt-2 space-y-2"}>
        {pending.map((event) => (
          <PendingTool
            key={event.id}
            event={event}
            approvals={approvals}
            compact={inline}
          />
        ))}
      </ul>
    </div>
  );
}
