import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { consoleUrl, DEFAULT_MODE, MOCK_URL } from "./consoles";
import { SURFACES } from "./surfaces";
import { LANDING_ROUTE } from "../../src/lib/routes";

/**
 * Walks the surface manifest and writes one screenshot per surface per theme
 * (plan 04 slice 4). Run with `pnpm fidelity:shots`; output lands in the
 * gitignored `fidelity-shots/<theme>/`.
 *
 * These are not assertions. A shot that renders is not a shot that matches the
 * reference — the comparison is the human half of .harness/rules/ui-evidence.md's fidelity clause,
 * made against docs/design-reference.md. What this guarantees is only that the
 * pass has a complete, named denominator to compare.
 *
 * Deliberately not a `toHaveScreenshot` baseline suite: pinning bytes would
 * redden CI on a font-hinting difference between two machines while saying
 * nothing about whether the console still looks like the reference.
 */

const OUT = "fidelity-shots";

async function signInWithPassword(page: Page, base: string) {
  await page.goto(`${base}/login`);
  await page.locator("form[data-hydrated]").waitFor();
  await page.getByLabel("Login name").fill("operator");
  await page.getByLabel("Password").fill("test-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(`${base}${LANDING_ROUTE}`);
}

async function signInWithSso(page: Page, base: string) {
  // Presentation-only mock session. Native OIDC protocol coverage belongs to
  // test/native/contract.spec.ts and its actual platform RP.
  await page.goto(`${base}/api/auth/login`);
  await page.waitForURL(`${base}${LANDING_ROUTE}`);
}

test.beforeEach(async ({ request }) => {
  // `request.post` resolves on 4xx/5xx too, so an unchecked call would let a
  // failed reset carry the previous surface's mutations into this shot — and
  // a shot of stale state still looks like a shot.
  const reset = await request.post(`${MOCK_URL}/__reset`);
  if (!reset.ok()) {
    throw new Error(`mock-platform reset failed: ${reset.status()}`);
  }
});

// Native surfaces require the real-platform walker in playwright.native.config.ts.
for (const surface of SURFACES.filter((s) => s.mode !== "platform")) {
  test(`shot: ${surface.id}`, async ({ page }, testInfo) => {
    const theme = testInfo.project.name;
    const mode = surface.mode ?? DEFAULT_MODE;
    // `use.baseURL` names one console and this pass walks two, so every
    // navigation below is absolute. A relative `goto` would land on whichever
    // console the config happens to name — which, for every surface but the
    // login page, still looks like a perfectly good shot.
    const base = consoleUrl(mode);

    // The login gate is the one route shot signed out, once per console
    // configuration, because what it offers *is* the configuration. Keyed on
    // the route rather than the id: two surfaces share it now.
    if (surface.route === "/login") {
      await page.context().clearCookies();
      await page.goto(`${base}${surface.route}`);
      await page.locator("form[data-hydrated]").waitFor();
    } else {
      if (mode === "sso") await signInWithSso(page, base);
      else await signInWithPassword(page, base);
      await page.goto(`${base}${surface.route}`);
      // The shell's platform probe resolves independently of the page's own
      // data; without this the sidebar is caught mid-"Checking Platform…".
      await page
        .locator('[data-testid="connection-dot"]:not([data-state="checking"])')
        .waitFor({ state: "attached" });
    }

    // Outside the branch, not inside the signed-in one: the gate has states a
    // URL cannot address too — a rejected password is only reachable by being
    // rejected — and a `setup` that silently never ran is a shot of the wrong
    // surface that still passes.
    await surface.setup?.(page);
    // Setups may reload the page to verify persisted navigation preferences.
    if (surface.route !== "/login") {
      await page
        .locator(
          '[data-testid="connection-dot"]:not([data-state="checking"]), [data-native-identity^="sign-out-"]',
        )
        .waitFor({ state: "attached" });
    }

    // Readiness, using the console's own loading convention: every skeleton
    // carries aria-busy, so their absence means the data arrived.
    //
    // Deliberately not `networkidle` — a session page holds its SSE stream
    // open, so the network is never idle and every trace surface times out.
    // And this check is only worth anything because the marker is uniform:
    // `DataTable` had no aria-busy, so the first run shot six lists of
    // skeleton bars, passed 46/46, and looked like coverage.
    await page.waitForFunction(
      () => !document.querySelector('[aria-busy="true"]'),
    );

    // A dialog is painted before its entry animation ends, so a shot taken on
    // `waitFor` alone catches it part-way through the fade — over a backdrop
    // that is still lightening. Two runs of the same build then differ across
    // essentially the whole frame (measured: 1,292,989 of 1,296,000 pixels on
    // `archive-confirm`), which makes every dialog shot unreadable as
    // evidence. The e2e axe pass hit this first and waits the same way.
    const dialog = page.getByRole("dialog");
    if (await dialog.count()) {
      await expect
        .poll(() =>
          dialog.first().evaluate((el) => getComputedStyle(el).opacity),
        )
        .toBe("1");
    }

    // The same lesson as the dialog fade above, one property down: a control
    // with `transition-colors` is painted before its transition ends, so a
    // shot taken the moment a state appears catches the colour part-way to it.
    // Measured on `login-invalid`: the border came out rgb(195,182,180), 18%
    // of the way from the resting border to the danger colour it settles on —
    // a shot that showed the indicator as roughly 1.6:1 when what ships is
    // 4.64:1. Infinite animations are excluded or this would never resolve.
    await page.evaluate(() =>
      Promise.all(
        document
          .getAnimations()
          .filter((a) => a.effect?.getTiming().iterations !== Infinity)
          // A transition on an element that is removed mid-flight rejects.
          .map((a) => a.finished.catch(() => undefined)),
      ),
    );

    await mkdir(`${OUT}/${theme}`, { recursive: true });
    await page.screenshot({
      path: `${OUT}/${theme}/${surface.id}.png`,
      fullPage: !surface.viewportOnly,
    });
  });
}
