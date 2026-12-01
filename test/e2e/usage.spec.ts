import { expect, test } from "@playwright/test";
import { signIn } from "./sign-in";

const MOCK = "http://127.0.0.1:18080";

test.beforeEach(async ({ request }) => {
  await request.post(`${MOCK}/__reset`);
});

/**
 * Plan 10 slice 5: Organization → Usage, the gateway's daily rollups and its
 * per-request ledger, through the `/admin/v1` native edge.
 */
test("read the month's usage, grouped and filtered", async ({ page }) => {
  await signIn(page);
  await page.locator('[data-nav-group="Spending & usage"]').click();
  await page.locator("nav [data-surface=usage]").click();
  await expect(page).toHaveURL(/\/usage$/);

  const requests = page.locator("[data-requests]");
  await expect(requests).not.toHaveAttribute("data-requests", "0");
  const all = Number(await requests.getAttribute("data-requests"));
  await expect(page.getByRole("listitem")).toHaveCount(30);

  await page
    .getByRole("combobox", { name: "Group by", exact: true })
    .selectOption("principal_id");
  await expect(page.locator("table[data-by=principal_id]")).toBeVisible();
  await expect(page.locator("[data-group=apikey_ci01]")).toContainText(
    "ci-deploy",
  );

  await page
    .getByRole("combobox", { name: "Model" })
    .selectOption("minimax-m3");
  await expect
    .poll(async () => Number(await requests.getAttribute("data-requests")))
    .toBeLessThan(all);
  await expect(page.locator("[data-group]")).toHaveCount(1);
});

test("follow a request to its session, and filter the ledger by one", async ({
  page,
}) => {
  await signIn(page, "/usage");
  await page.getByRole("link", { name: "Requests" }).click();
  await expect(page).toHaveURL(/\/usage\/requests$/);
  const rows = page.locator("[data-status]");
  await expect(rows).toHaveCount(4);
  await expect(
    page.getByRole("link", { name: /sesn_/ }).first(),
  ).toHaveAttribute("href", /^\/workspaces\/default\/sessions\/sesn_/);

  await page.getByLabel("Session ID").fill("sesn_01JA6MOCKGATEWAY000002");
  await page.getByLabel("Session ID").press("Enter");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toHaveAttribute("data-status", "502");
});

test("a full date column reveals its breakdown beside the column at either chart edge", async ({
  page,
}) => {
  await signIn(page, "/usage");
  const plot = page.getByRole("list", { name: "Cost per day" });
  const days = plot.getByRole("listitem");
  const tip = page.getByRole("tooltip");
  await expect(days).toHaveCount(30);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 880 });
    for (const side of ["first", "last"] as const) {
      const day = side === "first" ? days.first() : days.last();
      // The top corner is outside the actual bar, including on an empty day.
      await day.hover({ position: { x: 1, y: 2 } });
      await expect(tip.locator("time")).toHaveAttribute(
        "datetime",
        (await day.getAttribute("data-day"))!,
      );
      await expect(tip.locator("tfoot data")).toHaveAttribute(
        "value",
        (await day.getAttribute("data-cost"))!,
      );
      const lane = (await day.boundingBox())!;
      const card = (await tip.boundingBox())!;
      const bounds = (await plot.boundingBox())!;
      expect(card.y).toBeCloseTo(lane.y, 0);
      expect(card.x).toBeGreaterThanOrEqual(bounds.x - 1);
      expect(card.x + card.width).toBeLessThanOrEqual(
        bounds.x + bounds.width + 1,
      );
      if (side === "first")
        expect(card.x).toBeGreaterThanOrEqual(lane.x + lane.width - 1);
      else expect(card.x + card.width).toBeLessThanOrEqual(lane.x + 1);
      await expect(day).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await expect(days.nth(1)).toHaveCSS(
        "background-color",
        "rgba(0, 0, 0, 0)",
      );
      // Read the side card, then reach the next covered day at the baseline.
      await page.mouse.move(card.x + card.width / 2, card.y + 16);
      await expect(tip.locator("time")).toHaveAttribute(
        "datetime",
        (await day.getAttribute("data-day"))!,
      );
      const neighbor = side === "first" ? days.nth(1) : days.nth(28);
      await neighbor.hover({ position: { x: 1, y: lane.height - 2 } });
      await expect(tip.locator("time")).toHaveAttribute(
        "datetime",
        (await neighbor.getAttribute("data-day"))!,
      );
    }
    await page.keyboard.press("Escape");
    await expect(tip).toBeHidden();
  }
  const middle = days.nth(15);
  await middle.hover();
  const lane = (await middle.boundingBox())!;
  const card = (await tip.boundingBox())!;
  expect(card.y).toBeGreaterThan(lane.y + lane.height);
  await tip.hover();
  await expect(tip.locator("time")).toHaveAttribute(
    "datetime",
    (await middle.getAttribute("data-day"))!,
  );
});

// The grouped table scrolls on a phone instead of widening the page
// (PR #223 review).
test("probe: the overview fits a phone's width", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "/usage");
  await expect(
    page.locator("table[data-by] [data-group]").first(),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  // Ninety days of date labels must not run into each other.
  await page.getByRole("combobox").first().selectOption("90");
  await expect(page.locator("[role=list] > *")).toHaveCount(90);
  const boxes = await page
    .locator("[data-axis-day]")
    .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
  expect(boxes.length).toBeGreaterThan(1);
  for (let i = 1; i < boxes.length; i++)
    expect(boxes[i].left).toBeGreaterThanOrEqual(boxes[i - 1].right);
});

test("a console without a gateway hides its Usage link", async ({
  page,
  request,
}) => {
  await request.post(`${MOCK}/__unimplemented`, {
    data: { surfaces: ["model-gateway"] },
  });
  await signIn(page);
  await expect(page.locator('nav [data-nav-group="Agents"]')).toBeVisible();
  await expect(
    page.locator('nav [data-nav-group="Spending & usage"]'),
  ).toHaveCount(0);
  await page.goto("/usage");
  await expect(page.getByTestId("unavailable-surface")).toHaveAttribute(
    "data-surface",
    "usage",
  );
});
