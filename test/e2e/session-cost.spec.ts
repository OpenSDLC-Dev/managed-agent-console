import { expect, test } from "@playwright/test";
import { signIn } from "./sign-in";

const sessions = "/workspaces/default/sessions";
const research = "sesn_research0000000000001";
const child = "sthr_taskrunnerresearch0001";

test("one session cap follows the directory, Quickview and session detail; threads show their own costs", async ({
  page,
  request,
}) => {
  expect((await request.post("http://127.0.0.1:18080/__reset")).ok()).toBe(
    true,
  );
  await signIn(page, sessions + "?status=all");
  const row = page.getByRole("row").filter({
    has: page.getByRole("link", {
      name: "Survey agent frameworks",
      exact: true,
    }),
  });
  await expect(
    row.locator("[data-cost-cents][data-currency=CNY]"),
  ).toHaveAttribute("data-cost-cents", "187");
  await expect(
    row.locator("[data-budget-cents][data-currency=CNY]"),
  ).toHaveAttribute("data-budget-cents", "250");
  const free = page.getByRole("row").filter({
    has: page.getByRole("link", {
      name: "Install deps and run tests",
      exact: true,
    }),
  });
  await expect(
    free.locator("[data-cost-cents][data-currency=CNY]"),
  ).toHaveAttribute("data-cost-cents", "0");
  await expect(free.locator("[data-budget-cents]")).toHaveCount(0);
  await row.getByRole("button", { name: "Quickview" }).click();
  const preview = page.getByRole("region", { name: "Session details" });
  await expect(
    preview.locator("[data-cost-cents][data-currency=CNY]"),
  ).toHaveAttribute("data-cost-cents", "187");
  await expect(
    preview.locator("[data-budget-cents][data-currency=CNY]"),
  ).toHaveAttribute("data-budget-cents", "250");
  await preview.getByRole("link", { name: "Open", exact: true }).click();
  const overview = page.getByTestId("session-overview");
  await expect(
    overview.locator("[data-cost-cents][data-currency=CNY]"),
  ).toHaveAttribute("data-cost-cents", "187");
  await expect(
    overview.locator("[data-budget-cents][data-currency=CNY]"),
  ).toHaveAttribute("data-budget-cents", "250");
  await page.getByRole("tab", { name: "Threads", exact: true }).click();
  const childRow = page.locator(`tr[data-thread-id="${child}"]`);
  await expect(
    childRow.locator("[data-cost-cents][data-currency=CNY]"),
  ).toHaveAttribute("data-cost-cents", "29");
  await childRow.getByRole("button").click();
  await expect(page).toHaveURL(
    (url) =>
      url.pathname.endsWith(research) &&
      url.searchParams.get("thread") === child,
  );
  await page.reload();
  const thread = page.getByRole("region", { name: "Thread details" });
  await expect(
    thread.locator("[data-cost-cents][data-currency=CNY]"),
  ).toHaveAttribute("data-cost-cents", "29");
  await expect(
    thread.locator("[data-budget-cents][data-currency=CNY]"),
  ).toHaveAttribute("data-budget-cents", "250");
  await expect(
    page
      .getByTestId("session-chips")
      .locator("[data-cost-cents][data-currency=CNY]"),
  ).toHaveAttribute("data-cost-cents", "187");
});
