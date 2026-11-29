import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import {
  SessionBudget,
  SessionCost,
  SessionCostWithBudget,
} from "./session-cost";

afterEach(cleanup);

it("renders one yuan fen for a cost and cap and retains the reported currency", () => {
  const fen = { amount: "1", currency: "CNY" };
  const { container } = render(
    <SessionCostWithBudget
      cost={fen}
      budget={{ type: "limit", max_list_cost: fen }}
    />,
  );
  expect(container).toHaveTextContent("¥0.01 / ¥0.01");
  expect(container.querySelector("[data-budget-cents]")).toHaveAttribute(
    "data-currency",
    "CNY",
  );
});

it("shows a shared cap beside even an unavailable total and distinguishes an unbudgeted session", () => {
  const budget = {
    type: "limit" as const,
    max_list_cost: { amount: "30", currency: "USD" },
  };
  const { rerender, container } = render(
    <SessionCostWithBudget cost={null} budget={budget} />,
  );
  expect(screen.getByTitle("Session list cost unavailable")).toBeVisible();
  expect(container.querySelector("[data-budget-cents]")).toHaveTextContent(
    "$0.30",
  );
  const cost = { amount: "0", currency: "USD" };
  rerender(<SessionCostWithBudget cost={cost} budget={undefined} />);
  expect(screen.getByTitle("Session budget unavailable")).toBeVisible();
  rerender(<SessionCostWithBudget cost={cost} budget={null} />);
  expect(container).toHaveTextContent(/^\$0\.00$/);
  expect(
    container.querySelector("[data-budget-state=none]"),
  ).toBeInTheDocument();
  rerender(<SessionCost cost={cost} />);
  expect(container.querySelector("[data-budget-state]")).toBeNull();
  rerender(<SessionBudget budget={null} />);
  expect(screen.getByText("No budget")).toBeVisible();
  rerender(<SessionBudget budget={undefined} />);
  expect(screen.getByTitle("Session budget unavailable")).toHaveTextContent(
    "—",
  );
});

it.each([
  ["CNY", "¥"],
  ["USD", "$"],
])(
  "renders exact %s minor units for zero and large totals",
  (currency, symbol) => {
    const { rerender } = render(
      <SessionCost cost={{ amount: "0", currency }} />,
    );
    expect(screen.getByText(`${symbol}0.00`)).toHaveAttribute(
      "data-cost-cents",
      "0",
    );
    rerender(<SessionCost cost={{ amount: "900719925474099312", currency }} />);
    expect(
      screen.getByText(`${symbol}9,007,199,254,740,993.12`),
    ).toHaveAttribute("data-currency", currency);
    for (const cost of [
      null,
      undefined,
      { amount: "-1", currency },
      { amount: "1.8", currency },
      { amount: "20", currency: "" },
      { amount: "20", currency: "JPY" },
    ]) {
      rerender(<SessionCost cost={cost} />);
      expect(
        screen.getByTitle("Session list cost unavailable"),
      ).toHaveTextContent("—");
    }
  },
);
