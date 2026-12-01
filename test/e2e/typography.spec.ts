import { expect, test, type Locator } from "@playwright/test";
import { NAV_SECTIONS } from "../../src/lib/nav";
import { grantDashboardModelDiscovery } from "./dashboard-fixture";
import { signIn } from "./sign-in";

test.beforeEach(async ({ request }) => {
  expect((await request.post("http://127.0.0.1:18080/__reset")).ok()).toBe(
    true,
  );
});

for (const group of NAV_SECTIONS.flatMap((section) => section.groups)) {
  test(`all ${group.label} sidebar pages share the Dashboard title typography`, async ({
    page,
  }) => {
    await grantDashboardModelDiscovery(page);
    await signIn(page);
    const nav = page.getByRole("navigation", { name: "Main navigation" });
    const main = page.getByRole("main");
    const heading = main.getByRole("heading", { level: 1 });
    await expect(heading).toBeVisible();
    const family = await heading.evaluate(
      (el) => getComputedStyle(el).fontFamily,
    );
    expect(family).toMatch(/(?:^|,\s*)serif$/);

    async function checkTitle(destination: string) {
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme });
        const type = await heading.evaluate((el) => {
          const style = getComputedStyle(el);
          return {
            fontFamily: style.fontFamily,
            fontSize: style.fontSize,
            lineHeight: style.lineHeight,
            fontWeight: style.fontWeight,
            letterSpacing: style.letterSpacing,
          };
        });
        expect.soft(type, `${destination} in ${colorScheme}`).toEqual({
          fontFamily: family,
          fontSize: "22px",
          lineHeight: "28px",
          fontWeight: "500",
          letterSpacing: "normal",
        });
      }
    }
    await checkTitle("Dashboard");
    await nav.locator(`[data-nav-group="${group.label}"]`).click();
    for (const { href } of group.items) {
      const link = nav.locator(`a[href="${href}"]`);
      await link.click();
      await expect(page).toHaveURL((url) => url.pathname === href);
      await expect(link).toHaveAttribute("aria-current", "page");
      await expect(heading).toBeVisible();
      await expect(main.locator('[aria-busy="true"]:visible')).toHaveCount(0);
      await checkTitle(href);
    }
  });
}

test("vault controls, key account types and model routing shares fit with large text", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const cdp = await context.newCDPSession(page);
  await cdp.send("Page.setFontSizes", { fontSizes: { standard: 32 } });
  await signIn(page, "/workspaces/default/vaults/vlt_github00000000000001");
  const add = page.getByRole("button", { name: "Add credential", exact: true });
  await expect(add).toBeVisible();
  expect
    .soft(await add.evaluate((el) => el.getBoundingClientRect().right))
    .toBeLessThanOrEqual(390);

  async function textOverhang(label: Locator) {
    await expect(label).toBeVisible();
    return label.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const ink = range.getBoundingClientRect();
      const cell = el.getBoundingClientRect();
      return Math.max(ink.right - cell.right, cell.left - ink.left);
    });
  }
  await page.goto("/settings/keys");
  const account = page
    .locator('[data-owner-type="service_account_actor"]')
    .getByText("Service account", { exact: true });
  expect.soft(await textOverhang(account)).toBeLessThanOrEqual(1);
  await page.goto("/models?model=agent-default");
  await page.getByRole("button", { name: "Edit routing", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const share = dialog.locator('[data-share="1"]').first();
  expect.soft(await textOverhang(share)).toBeLessThanOrEqual(1);
  const weight = dialog.getByRole("textbox", { name: / weight$/ }).first();
  await weight.fill("100");
  const room = await weight.evaluate((el: HTMLInputElement) => {
    const style = getComputedStyle(el);
    const canvas = document.createElement("canvas").getContext("2d")!;
    canvas.font = style.font;
    return (
      parseFloat(style.width) -
      parseFloat(style.borderLeftWidth) -
      parseFloat(style.borderRightWidth) -
      parseFloat(style.paddingLeft) -
      parseFloat(style.paddingRight) -
      canvas.measureText(el.value).width
    );
  });
  expect(room).toBeGreaterThanOrEqual(0);
  expect(
    await dialog.evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
});

test("Usage keeps its type hierarchy at the browser's preferred font size", async ({
  page,
  context,
}) => {
  await signIn(page, "/usage");
  const cdp = await context.newCDPSession(page);
  for (const base of [16, 32]) {
    await cdp.send("Page.setFontSizes", { fontSizes: { standard: base } });
    await page.reload();
    const unit = base / 16;
    const title = page.getByRole("heading", { name: "Usage", exact: true });
    await expect(page.locator("body")).toHaveCSS("font-size", 14 * unit + "px");
    await expect(title).toHaveCSS("font-size", 22 * unit + "px");
    await expect(title).toHaveCSS("line-height", 28 * unit + "px");
    await expect(title).toHaveCSS("font-family", /(?:^|,\s*)serif$/);
    const chart = page.getByRole("figure", { name: "Cost per day" });
    await expect(chart.locator("figcaption")).toHaveCSS(
      "font-size",
      15 * unit + "px",
    );
    await expect(chart.locator("[data-axis-day]").first()).toHaveCSS(
      "font-size",
      11 * unit + "px",
    );
    await expect(
      page.locator("#input-tokens").getByText("Input tokens", { exact: true }),
    ).toHaveCSS("font-size", 14 * unit + "px");
    const cost = page.locator("table[data-by] td[data-cost]").first();
    await expect(cost).toHaveCSS("font-size", 14 * unit + "px");
    await expect(cost).toHaveCSS("font-variant-numeric", "tabular-nums");
    await page.setViewportSize({ width: 390, height: 844 });
    const dates = await chart
      .locator("[data-axis-day]:visible")
      .evaluateAll((labels) =>
        labels.map((label) => label.getBoundingClientRect().toJSON()),
      );
    expect(dates.length).toBeGreaterThan(1);
    for (let i = 1; i < dates.length; i++) {
      expect(dates[i].left).toBeGreaterThanOrEqual(dates[i - 1].right);
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      ),
    ).toBeLessThanOrEqual(0);
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  // On the first day of a month a single date spans the entire plot.
  await page.clock.setFixedTime(new Date("2026-12-01T12:00:00Z"));
  await page.goto("/usage?range=mtd");
  const day = page
    .getByRole("list", { name: "Cost per day" })
    .getByRole("listitem");
  await expect(day).toHaveCount(1);
  const lane = (await day.boundingBox())!;
  const date = (await day.locator("[data-axis-day]").boundingBox())!;
  expect(date.x + date.width / 2).toBeCloseTo(lane.x + lane.width / 2, 0);
});

test("Sessions and Playground share the page title; the code mirror matches the editor", async ({
  page,
  context,
}) => {
  await signIn(page, "/workspaces/default/sessions?status=all");
  const title = page.getByRole("heading", { level: 1 });
  await expect(title).toHaveCSS("font-family", /(?:^|,\s*)serif$/);
  const family = await title.evaluate((el) => getComputedStyle(el).fontFamily);
  await expect(title).toHaveCSS("font-size", "22px");
  const cdp = await context.newCDPSession(page);
  await cdp.send("Page.setFontSizes", { fontSizes: { standard: 32 } });
  await grantDashboardModelDiscovery(page);
  await page.goto("/workspaces/default/playground");
  await expect(title).toHaveCSS("font-family", family);
  await expect(title).toHaveCSS("font-size", "44px");
  await expect(
    page.getByRole("heading", { name: "Build your request" }),
  ).toHaveCSS("font-size", "30px");
  await page.getByText("Code", { exact: true }).click();
  const editor = page.getByRole("textbox", { name: "cURL request code" });
  await expect(editor).toHaveCSS("font-family", /monospace/);
  for (const layer of [
    editor,
    page
      .locator(".syntax-editor pre")
      .filter({ has: page.locator('code[data-language="bash"]') }),
  ]) {
    await expect(layer).toHaveCSS("font-size", "26px");
    await expect(layer).toHaveCSS("line-height", "42px");
  }
});

test("long session prose has a desktop measure and fills the available width on a phone", async ({
  page,
}) => {
  const id = "sesn_gatedbash00000000001";
  const message =
    "Review the session and its budget. 任务进度与费用已更新。".repeat(18);
  await page.route(
    "**/proxy/v1/sessions/" + id + "/events?*",
    async (route) => {
      const response = await route.fetch();
      const events = await response.json();
      for (const event of events.data) {
        if (event.type === "user.message")
          event.content = [{ type: "text", text: message }];
      }
      await route.fulfill({ response, json: events });
    },
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, "/workspaces/default/sessions/" + id);
  const prose = page.getByText(message, { exact: true });
  await expect(prose).toBeVisible();
  async function widths() {
    return prose.evaluate((el) => {
      const button = el.closest("button")!;
      const style = getComputedStyle(button);
      return {
        text: el.getBoundingClientRect().width,
        available:
          button.clientWidth -
          parseFloat(style.paddingLeft) -
          parseFloat(style.paddingRight),
        overflow: document.documentElement.scrollWidth - innerWidth,
      };
    });
  }
  const desktop = await widths();
  expect(desktop.available - desktop.text).toBeGreaterThan(50);
  await page.setViewportSize({ width: 390, height: 844 });
  const mobile = await widths();
  expect(mobile.text).toBeCloseTo(mobile.available, 0);
  expect(mobile.overflow).toBeLessThanOrEqual(0);
});
