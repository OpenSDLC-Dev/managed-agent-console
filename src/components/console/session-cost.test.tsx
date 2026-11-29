import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { SessionCost } from "./session-cost";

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
