import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { SessionBudget, SessionCost } from "./session-cost";

afterEach(cleanup);

it("shows a shared cap beside even an unavailable total and distinguishes an unbudgeted session", () => {
  const budget = {
    type: "limit" as const,
    max_list_cost: { amount: "30", currency: "USD" },
  };
  const { rerender, container } = render(
    <SessionCost cost={null} budget={budget} />,
  );
  expect(screen.getByTitle("Session list cost unavailable")).toBeVisible();
  expect(container.querySelector("[data-budget-cents]")).toHaveTextContent(
    "$0.30",
  );
  rerender(<SessionBudget budget={null} />);
  expect(screen.getByText("No budget")).toBeVisible();
  rerender(<SessionBudget budget={undefined} />);
  expect(screen.getByTitle("Session budget unavailable")).toHaveTextContent(
    "—",
  );
});

it("renders exact reported USD cents, including free sessions and amounts larger than a JS integer", () => {
  const { rerender } = render(
    <SessionCost cost={{ amount: "0", currency: "USD" }} />,
  );
  expect(screen.getByText("$0.00")).toHaveAttribute("data-cost-cents", "0");
  rerender(
    <SessionCost cost={{ amount: "900719925474099312", currency: "USD" }} />,
  );
  expect(screen.getByText("$9,007,199,254,740,993.12")).toHaveAttribute(
    "data-currency",
    "USD",
  );
  for (const cost of [
    null,
    undefined,
    { amount: "-1", currency: "USD" },
    { amount: "1.8", currency: "USD" },
    { amount: "20", currency: "" },
  ]) {
    rerender(<SessionCost cost={cost} />);
    expect(
      screen.getByTitle("Session list cost unavailable"),
    ).toHaveTextContent("—");
  }
});
