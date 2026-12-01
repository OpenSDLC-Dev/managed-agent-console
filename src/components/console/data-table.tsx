import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export interface Column<T> {
  key: string;
  header: React.ReactNode;
  className?: string;
  cell: (row: T) => React.ReactNode;
}

export function DataTable<T>({
  label,
  columns,
  rows,
  rowKey,
  loading,
  empty,
  onRowClick,
  activeRowKey,
}: {
  label?: string;
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  loading?: boolean;
  empty?: React.ReactNode;
  onRowClick?: (row: T) => void;
  activeRowKey?: string;
}) {
  return (
    <div>
      <Table aria-label={label}>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            {columns.map((column) => (
              <TableHead
                key={column.key}
                className={cn(
                  // Reference: 13px/500, #52514E, 32px header row.
                  "h-8 text-compact font-medium text-muted-foreground",
                  column.className,
                )}
              >
                {column.header}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        {/* Same loading marker as DetailSkeleton/ListSkeleton, so "is this
            surface still loading?" has one console-wide answer — for a screen
            reader, and for the fidelity walker, which would otherwise shoot a
            table of skeleton bars and call it the populated surface. */}
        <TableBody aria-busy={loading && rows.length === 0 ? true : undefined}>
          {loading &&
            rows.length === 0 &&
            Array.from({ length: 3 }).map((_, i) => (
              <TableRow key={i} className="hover:bg-transparent">
                {columns.map((column) => (
                  <TableCell key={column.key} className="py-2.5">
                    <Skeleton className="h-4 w-24" />
                  </TableCell>
                ))}
              </TableRow>
            ))}
          {rows.map((row) => (
            <TableRow
              key={rowKey(row)}
              data-state={rowKey(row) === activeRowKey ? "selected" : undefined}
              onClick={
                onRowClick
                  ? (event) => {
                      event.currentTarget.focus();
                      onRowClick(row);
                    }
                  : undefined
              }
              tabIndex={onRowClick ? 0 : undefined}
              onKeyDown={
                onRowClick
                  ? (event) => {
                      if (event.target !== event.currentTarget) return;
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        onRowClick(row);
                      }
                    }
                  : undefined
              }
              className={cn(
                onRowClick && "cursor-pointer focus-visible:bg-secondary/60",
              )}
            >
              {columns.map((column) => (
                <TableCell
                  key={column.key}
                  className={cn("py-2.5 text-sm", column.className)}
                >
                  {column.cell(row)}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {!loading && rows.length === 0 && empty}
    </div>
  );
}
