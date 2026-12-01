import { cn } from "@/lib/utils";

export function PageHeader({
  title,
  subtitle,
  serifTitle,
  actions,
  className,
}: {
  title: string;
  subtitle?: string;
  serifTitle?: boolean;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn("flex items-start justify-between gap-4 pb-5", className)}
    >
      <div>
        <h1
          className={cn(
            "text-foreground",
            serifTitle
              ? "console-page-title"
              : "text-title leading-7 font-medium",
          )}
        >
          {title}
        </h1>
        {subtitle && (
          <p className="mt-1 text-sm leading-5 text-muted-foreground">
            {subtitle}
          </p>
        )}
      </div>
      {actions && <div className="shrink-0">{actions}</div>}
    </div>
  );
}
