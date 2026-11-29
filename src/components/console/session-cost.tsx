import type { Session, SessionUsage } from "@/lib/platform/types";

const dollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});

/** Managed Agents reports USD cents as a decimal integer string. */
function formatAmount(cost: SessionUsage["list_cost"]) {
  if (
    cost?.currency !== "USD" ||
    typeof cost.amount !== "string" ||
    !/^(0|[1-9]\d*)$/.test(cost.amount)
  ) {
    return null;
  }
  const cents = cost.amount.padStart(3, "0");
  return dollars
    .formatToParts(BigInt(cents.slice(0, -2)))
    .map((part) => (part.type === "fraction" ? cents.slice(-2) : part.value))
    .join("");
}

export function SessionBudget({ budget }: { budget: Session["budget"] }) {
  if (budget === null) {
    return <span data-budget-state="none">No budget</span>;
  }
  const cap = budget?.max_list_cost;
  const value = cap?.amount !== "0" && formatAmount(cap);
  return value ? (
    <span
      className="whitespace-nowrap tabular-nums"
      data-budget-cents={cap?.amount}
      title={`Session budget: ${value}`}
    >
      {value}
    </span>
  ) : (
    <span
      className="text-muted-foreground"
      data-budget-state="unknown"
      title="Session budget unavailable"
    >
      —
    </span>
  );
}

export function SessionCost({ cost }: { cost: SessionUsage["list_cost"] }) {
  const value = formatAmount(cost);
  return value ? (
    <span
      className="whitespace-nowrap tabular-nums"
      data-cost-cents={cost?.amount}
      data-currency={cost?.currency}
      title={`List cost before any discounts: ${value}`}
    >
      {value}
    </span>
  ) : (
    <span
      className="text-muted-foreground"
      data-cost-state="unknown"
      title="Session list cost unavailable"
    >
      —
    </span>
  );
}

export function SessionCostWithBudget({
  cost,
  budget,
}: {
  cost: SessionUsage["list_cost"];
  budget: Session["budget"];
}) {
  return (
    <span
      className="whitespace-nowrap"
      data-budget-state={budget === null ? "none" : undefined}
    >
      <SessionCost cost={cost} />
      {budget !== null && (
        <span className="text-muted-foreground">
          {" "}
          / <SessionBudget budget={budget} />
        </span>
      )}
    </span>
  );
}
