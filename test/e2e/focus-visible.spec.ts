import { expect, test, type Locator } from "@playwright/test";
import { grantToolModels } from "./playground-tools-fixture";
import { signIn } from "./sign-in";

test.beforeEach(async ({ request }) => {
  await request.post("http://127.0.0.1:18080/__reset");
});

async function visibleFocus(locator: Locator) {
  return locator.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      focusVisible: element.matches(":focus-visible"),
      boxShadow: style.boxShadow,
    };
  });
}

async function expectVisibleFocus(locator: Locator) {
  await expect(locator).toBeFocused();
  const indicator = await visibleFocus(locator);
  expect(indicator.focusVisible).toBe(true);
  expect(indicator.boxShadow).not.toBe("none");
  expect(indicator.boxShadow).toMatch(/[23]px/);
}

const fieldBlue = { light: "rgb(37, 125, 224)", dark: "rgb(118, 172, 255)" };

async function expectFieldFocus(field: Locator, color: string, frame = field) {
  await expect(field).toBeFocused();
  await expect(frame).toHaveCSS("outline-color", color);
  await expect(frame).toHaveCSS("outline-style", "solid");
  await expect(frame).toHaveCSS("outline-width", "1px");
  // A solid spread shadow would add another line outside the outline.
  await expect(frame).not.toHaveCSS("box-shadow", /0px 0px 0px [1-9]/);
  if (frame !== field) {
    await expect(field).toHaveCSS("outline-style", "none");
    await expect(field).toHaveCSS("box-shadow", "none");
  }
}

for (const scheme of ["light", "dark"] as const) {
  test(`text fields share one focus line in ${scheme} mode`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/login");
    const login = page.getByLabel("Login name");
    const password = page.getByLabel("Password");
    const bounds = await password.boundingBox();
    await login.click();
    await expectFieldFocus(login, fieldBlue[scheme]);
    await page.keyboard.press("Tab");
    await expectFieldFocus(password, fieldBlue[scheme]);
    expect(await password.boundingBox()).toEqual(bounds);
    await expect(login).not.toHaveCSS("outline-style", "solid");

    await grantToolModels(page);
    await signIn(page, "/workspaces/default/playground");
    const prompt = page.getByRole("textbox", { name: "Prompt", exact: true });
    await prompt.click();
    await expectFieldFocus(prompt, fieldBlue[scheme]);
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await page
      .getByRole("menuitem", { name: "Custom tool", exact: true })
      .click();
    const schema = page.getByLabel("Input schema");
    await schema.click();
    await expectFieldFocus(schema, fieldBlue[scheme]);
    const validBorder = await schema.evaluate(
      (node) => getComputedStyle(node).borderColor,
    );
    await schema.fill("{");
    await expect(schema).toHaveAttribute("aria-invalid", "true");
    await expect(schema).toHaveCSS("outline-offset", "0px");
    const errorBorder = await schema.evaluate(
      (node) => getComputedStyle(node).borderColor,
    );
    expect(errorBorder).not.toBe(validBorder);
    await schema.press("Escape");
    await page.keyboard.press("Tab");
    await expect(schema).not.toBeFocused();
    await expect(schema).toHaveCSS("border-color", errorBorder);
    await page.keyboard.press("Shift+Tab");
    await expectFieldFocus(schema, fieldBlue[scheme]);
  });
}

test("the Quickstart composer frames just text focus, including in forced colors", async ({
  page,
}) => {
  await signIn(page, "/workspaces/default/agent-quickstart");
  const draft = page.getByRole("textbox", { name: "Describe your agent" });
  const frame = draft.locator("..");
  await draft.fill("A support agent");
  await expectFieldFocus(draft, fieldBlue.light, frame);
  await page.emulateMedia({ forcedColors: "active" });
  await expect(frame).toHaveCSS("outline-style", "solid");
  await expect(frame).toHaveCSS("outline-width", "1px");
  await expect(frame).not.toHaveCSS("outline-color", fieldBlue.light);
  await page.keyboard.press("Tab");
  await expect(
    frame.getByRole("button", { name: "Create agent" }),
  ).toBeFocused();
  await expect(frame).not.toHaveCSS("outline-style", "solid");
});

test("keyboard focus scrolls out from behind the console header", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 600 });
  await signIn(page);
  const createKey = page.getByRole("button", { name: "Get API key" });
  await page.getByRole("link", { name: "Build an agent" }).focus();
  await createKey.evaluate((element) => {
    window.scrollBy(0, element.getBoundingClientRect().top - 16);
  });
  const headerBottom = await page
    .locator("[data-console-header]")
    .evaluate((element) => element.getBoundingClientRect().bottom);
  expect((await createKey.boundingBox())!.y).toBeLessThan(headerBottom);
  await page.keyboard.press("Shift+Tab");
  await expect(createKey).toBeFocused();
  await expect
    .poll(async () => (await createKey.boundingBox())!.y)
    .toBeGreaterThanOrEqual(headerBottom);
});

test("keyboard focus stays visible across composite controls", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/workspaces/default/sessions/sesn_research0000000000001");
  const composer = page.getByRole("textbox", {
    name: "Message to the session",
  });
  await composer.click();
  await expectFieldFocus(composer, fieldBlue.light, composer.locator(".."));

  await page.getByRole("button", { name: /^Search Console/ }).click();
  await expectFieldFocus(
    page.getByRole("combobox", {
      name: "Command palette",
    }),
    fieldBlue.light,
  );
  await page.keyboard.press("Escape");

  await page.goto("/workspaces/default/deployments");
  await expect(page.getByText("Weekly research digest")).toBeVisible();
  const status = page.getByRole("combobox", { name: "Deployment status" });
  await status.focus();
  await page.keyboard.press("ArrowDown");
  await expectVisibleFocus(page.getByRole("option", { name: "All live" }));
  await page.keyboard.press("Escape");

  const actions = page.getByRole("button", { name: "More actions" }).first();
  await actions.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowDown");
  await expectVisibleFocus(page.getByRole("menuitem", { name: "Archive" }));
});
