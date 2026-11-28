"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MoreHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/**
 * The row/detail ⋯ menu: Archive and/or Delete, with confirmation by default.
 * Sessions opt into the recorded direct-archive interaction. The menu is portaled
 * so a last-row open is not clipped by the table's overflow-x-auto.
 */
export function ResourceActions({
  resource,
  archived,
  archiveWarning,
  deleteDescription,
  onArchive,
  onDelete,
  onDownload,
  onInterrupt,
  interruptPending,
  archivePending,
  deletePending,
  confirmArchive = true,
  menuLabel = "More actions",
}: {
  resource: string;
  archived?: boolean;
  archiveWarning?: string;
  deleteDescription?: string;
  onArchive?: () => void;
  onDelete?: () => void;
  onDownload?: () => void;
  onInterrupt?: () => void;
  interruptPending?: boolean;
  archivePending?: boolean;
  deletePending?: boolean;
  confirmArchive?: boolean;
  menuLabel?: string;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState({ top: 0, right: 0 });
  const [confirm, setConfirm] = useState<"archive" | "delete" | null>(null);
  const canArchive = !!onArchive && !archived;
  const canDelete = !!onDelete;
  const canDownload = !!onDownload;
  const canInterrupt = !!onInterrupt;

  useEffect(() => {
    if (!menuOpen) return;
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>(
        '[role="menuitem"]:not(:disabled)',
      ) ?? [],
    );
    if (!items.includes(document.activeElement as HTMLButtonElement))
      items[0]?.focus();
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      setMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuOpen(false);
        triggerRef.current?.focus();
        return;
      }
      if (event.key === "Tab") {
        setMenuOpen(false);
        triggerRef.current?.focus();
        return;
      }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const current = items.indexOf(
        document.activeElement as HTMLButtonElement,
      );
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? items.length - 1
            : event.key === "ArrowDown"
              ? (current + 1) % items.length
              : (current - 1 + items.length) % items.length;
      items[next]?.focus();
    };
    const menu = menuRef.current;
    document.addEventListener("mousedown", onDown);
    menu?.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      menu?.removeEventListener("keydown", onKey);
    };
  }, [
    menuOpen,
    canArchive,
    canDelete,
    canDownload,
    canInterrupt,
    archivePending,
    deletePending,
    interruptPending,
  ]);

  if (!canArchive && !canDelete && !onDownload && !onInterrupt) return null;

  const stop = (event: React.SyntheticEvent) => event.stopPropagation();

  const toggleMenu = () => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) {
      setMenuPos({
        top: rect.bottom + 4,
        right: window.innerWidth - rect.right,
      });
    }
    setMenuOpen((open) => !open);
  };

  return (
    <div data-testid="resource-actions" onClick={stop} onKeyDown={stop}>
      <Button
        ref={triggerRef}
        type="button"
        variant="ghost"
        size="sm"
        className="h-7 w-7 p-0 text-muted-foreground"
        aria-label={menuLabel}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        disabled={
          deletePending || (!!archivePending && !canDelete && !onDownload)
        }
        onClick={toggleMenu}
      >
        <MoreHorizontal className="size-4" />
      </Button>
      {menuOpen &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            className="fixed z-50 min-w-36 rounded-lg border bg-popover p-1 shadow-md"
            style={{ top: menuPos.top, right: menuPos.right }}
          >
            {onInterrupt && (
              <button
                type="button"
                role="menuitem"
                disabled={interruptPending || archivePending}
                className="flex w-full rounded-md px-2 py-1.5 text-left text-sm outline-hidden hover:bg-accent focus:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                onClick={() => {
                  setMenuOpen(false);
                  triggerRef.current?.focus();
                  onInterrupt();
                }}
              >
                Send interrupt
              </button>
            )}
            {onDownload && (
              <button
                type="button"
                role="menuitem"
                className="flex w-full rounded-md px-2 py-1.5 text-left text-sm outline-hidden hover:bg-accent focus:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                onClick={() => {
                  setMenuOpen(false);
                  triggerRef.current?.focus();
                  onDownload();
                }}
              >
                Download
              </button>
            )}
            {canArchive && (
              <button
                type="button"
                role="menuitem"
                disabled={archivePending}
                className="flex w-full rounded-md px-2 py-1.5 text-left text-sm outline-hidden hover:bg-accent focus:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                onClick={() => {
                  setMenuOpen(false);
                  if (confirmArchive) setConfirm("archive");
                  else {
                    triggerRef.current?.focus();
                    onArchive?.();
                  }
                }}
              >
                Archive
              </button>
            )}
            {canDelete && (
              <button
                type="button"
                role="menuitem"
                disabled={deletePending}
                className="flex w-full rounded-md px-2 py-1.5 text-left text-sm text-destructive outline-hidden hover:bg-destructive-surface/10 focus:bg-destructive-surface/10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                onClick={() => {
                  setMenuOpen(false);
                  setConfirm("delete");
                }}
              >
                Delete
              </button>
            )}
          </div>,
          document.body,
        )}
      <Dialog
        open={confirm !== null}
        onOpenChange={(open) => {
          if (!open) setConfirm(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {confirm === "delete" ? "Delete" : "Archive"} this {resource}?
            </DialogTitle>
            <DialogDescription>
              {confirm === "delete"
                ? (deleteDescription ??
                  `Deleting is permanent and cannot be undone.`)
                : `Archiving is terminal on the platform — the ${resource} becomes read-only and cannot be unarchived.${archiveWarning ? ` ${archiveWarning}` : ""}`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={confirm === "delete" ? deletePending : archivePending}
              onClick={() => {
                if (confirm === "delete") onDelete?.();
                else onArchive?.();
                setConfirm(null);
              }}
            >
              {confirm === "delete" ? "Delete" : "Archive"} {resource}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
