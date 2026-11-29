import type { SessionUsage } from "@/lib/platform/types";

const dollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});

/** Managed Agents reports USD cents as a decimal integer string. */
export function SessionCost({ cost }: { cost: SessionUsage["list_cost"] }) {
  if (
    cost?.currency !== "USD" ||
    typeof cost.amount !== "string" ||
    !/^\d+$/.test(cost.amount)
  ) {
    return (
      <span
        className="text-muted-foreground"
        title="Session list cost unavailable"
      >
        —
      </span>
    );
  }
  const cents = cost.amount.padStart(3, "0");
  const value = dollars
    .formatToParts(BigInt(cents.slice(0, -2)))
    .map((part) => (part.type === "fraction" ? cents.slice(-2) : part.value))
    .join("");
  return (
    <span
      className="whitespace-nowrap tabular-nums"
      data-cost-cents={cost.amount}
      data-currency={cost.currency}
    >
      {value}
    </span>
  );
}
