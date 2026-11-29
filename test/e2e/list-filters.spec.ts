import { expect, test } from "@playwright/test";
import { signIn } from "./sign-in";

const MOCK = "http://127.0.0.1:18080";

test.beforeEach(async ({ request }) => {
  await request.post(`${MOCK}/__reset`);
});

test("sessions filter by agent: archived included, options paged beyond 100", async ({
  page,
  request,
}) => {
  // Seed 120 agents so the options list spans two pages (limit 100/page).
  for (let i = 0; i < 120; i++) {
    await request.post(`${MOCK}/v1/agents`, {
      headers: {
        "x-api-key": "sk-map-api01-mock-owned-test-key-00000000000000000000001",
      },
      data: {
        name: `Fleet agent ${String(i).padStart(3, "0")}`,
        model: "claude-sonnet-4-8",
        tools: [],
      },
    });
  }

  await signIn(page);
  // The options query itself must include archived agents.
  const optionsRequest = page.waitForRequest(
    (req) =>
      req.url().includes("/api/organizations/default/proxy/v1/agents") &&
      req.url().includes("include_archived=true") &&
      req.url().includes("limit=100"),
  );
  await page.locator('[data-nav-group="Agents"]').click();
  await page.getByRole("link", { name: "Sessions", exact: true }).click();
  await optionsRequest;
  await expect(
    page.getByRole("cell", { name: /Install deps and run tests/ }),
  ).toBeVisible();

  // The archived fixture agent is offered, badged.
  await page.getByRole("combobox", { name: "Agent filter" }).click();
  await expect(
    page.getByRole("option", { name: /Retired agent archived/ }),
  ).toBeVisible();

  // An agent past the first options page is selectable and filters
  // serverside. The mock prepends created agents, so the newest 100 fill
  // page one — "Fleet agent 019" (position 101) proves the second page.
  const filtered = page.waitForRequest((req) =>
    req.url().includes("agent_id="),
  );
  await page.getByRole("option", { name: "Fleet agent 019" }).click();
  await filtered;
  await expect(page.getByText("No matching sessions")).toBeVisible();

  // Filtering to a real agent narrows the table to its sessions.
  await page.getByRole("combobox", { name: "Agent filter" }).click();
  await page.getByRole("option", { name: "General task agent" }).click();
  await expect(
    page.getByRole("cell", { name: /Install deps and run tests/ }),
  ).toBeVisible();
  await expect(page.getByText("Survey agent frameworks")).toBeHidden();
});

test("created presets bound sessions and agents lists serverside", async ({
  page,
}) => {
  await signIn(page, "/workspaces/default/agents");

  // Fixture agents were created before today: a 24h bound empties the list.
  const boundedAgents = page.waitForRequest((req) =>
    req.url().includes("created_at%5Bgte%5D="),
  );
  await page.getByRole("combobox", { name: "Created filter" }).click();
  await page.getByRole("option", { name: "Last 24 hours" }).click();
  await boundedAgents;
  await expect(page.getByText("No matching agents")).toBeVisible();
  await page.getByRole("combobox", { name: "Created filter" }).click();
  await page.getByRole("option", { name: "All time" }).click();
  await expect(
    page.getByRole("cell", { name: /Deep researcher/ }),
  ).toBeVisible();

  // Same on sessions.
  await page.getByRole("link", { name: "Sessions", exact: true }).click();
  await expect(
    page.getByRole("cell", { name: /Install deps and run tests/ }),
  ).toBeVisible();
  const boundedSessions = page.waitForRequest(
    (req) =>
      new URL(req.url()).pathname ===
        "/api/console/organizations/default/workspaces/default/sessions" &&
      req.url().includes("created_at%5Bgte%5D="),
  );
  await page.getByRole("combobox", { name: "Created filter" }).click();
  await page.getByRole("option", { name: "Last day" }).click();
  await boundedSessions;
  await expect(page.getByText("No matching sessions")).toBeVisible();
});
