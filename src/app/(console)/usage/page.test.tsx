import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import UsagePage from "./page";
import UsageRequestsPage from "./requests/page";
import { stubGatewayFetch } from "@/../test/mock-platform/gateway-fetch";
import {
  gatewayFixtures,
  resetGateway,
} from "@/../test/mock-platform/gateway.mjs";
import type { GatewayDailyUsage, GatewayUsageRow } from "@/lib/platform/types";
import { useTestSearchParams } from "@/../test/search-params";

const navigation = { pathname: "/usage" };
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useSearchParams: () => useTestSearchParams(),
  useRouter: () => ({ push: vi.fn() }),
}));

resetGateway();
const fixtures = gatewayFixtures();
const daily = fixtures.daily as GatewayDailyUsage[];
const ledger = fixtures.ledger as GatewayUsageRow[];

const KEYS = [
  {
    type: "api_key",
    id: "apikey_ci01",
    name: "ci-deploy",
    created_by: { id: "principal_op01", type: "principal" },
    status: "active",
  },
];

/** The mock gateway, and the console's key list for names. */
function stub() {
  return stubGatewayFetch((_method, rest) =>
    rest.endsWith("/api_keys") ? Response.json(KEYS) : undefined,
  );
}

function renderPage(page: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{page}</QueryClientProvider>,
  );
}

const reads = (fetchMock: ReturnType<typeof stub>, path: string) =>
  fetchMock.mock.calls
    .map(([url]) => new URL(String(url), "http://console"))
    .filter((u) => u.pathname === `/admin/v1/${path}`);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  navigation.pathname = "/usage";
  vi.useRealTimers();
});

describe("Usage overview", () => {
  it("identifies a whitespace-only key by its ID in the cost filter", async () => {
    const id = "apikey_spaces";
    window.history.replaceState(null, "", `/usage?api_key=${id}&range=mtd`);
    stubGatewayFetch((_method, rest) =>
      rest.endsWith("/api_keys")
        ? Response.json([...KEYS, { ...KEYS[0], id, name: "  " }])
        : undefined,
    );
    renderPage(<UsagePage />);
    const select = screen.getByRole("combobox", { name: "API key" });
    await within(select).findByRole("option", { name: "ci-deploy" });
    expect(select).toHaveDisplayValue(id);
  });

  it("clears the active chart bar when history restores a shorter cached period", async () => {
    window.history.replaceState(null, "", "/usage?range=7");
    stub();
    renderPage(<UsagePage />);
    const bars = () =>
      within(screen.getByRole("list", { name: "Cost per day" })).getAllByRole(
        "listitem",
      );
    await waitFor(() => expect(bars()).toHaveLength(7));
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Range" }),
      "90",
    );
    await waitFor(() => expect(bars()).toHaveLength(90));
    act(() => bars()[75].focus());
    expect(screen.getByRole("tooltip")).toBeVisible();
    act(() => {
      window.history.replaceState(null, "", "/usage?range=7");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(bars()).toHaveLength(7);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it.each([
    ["2026-03-01T00:15:00Z", "2026-03-01", "2026-03-01"],
    ["2028-02-28T23:30:00-02:00", "2028-02-01", "2028-02-29"],
  ])(
    "opens View cost for %s with this UTC month and exactly one key",
    async (now, from, to) => {
      vi.setSystemTime(new Date(now));
      window.history.replaceState(
        null,
        "",
        "/usage?api_key=apikey_ci01&range=mtd",
      );
      const fetchMock = stub();
      renderPage(<UsagePage />);
      await waitFor(() =>
        expect(reads(fetchMock, "usage/daily")).toHaveLength(1),
      );
      const params = reads(fetchMock, "usage/daily")[0].searchParams;
      expect(Object.fromEntries(params)).toEqual({
        from,
        to,
        api_key_id: "apikey_ci01",
      });
      expect(screen.getByRole("combobox", { name: "Range" })).toHaveValue(
        "mtd",
      );
      expect(screen.getByRole("combobox", { name: "API key" })).toHaveValue(
        "apikey_ci01",
      );
    },
  );

  it("updates the URL on manual changes and follows a new key on the mounted page", async () => {
    window.history.replaceState(
      null,
      "",
      "/usage?api_key=apikey_old&range=mtd",
    );
    const fetchMock = stub();
    renderPage(<UsagePage />);
    const key = await screen.findByRole("combobox", { name: "API key" });
    expect(key).toHaveValue("apikey_old");
    await userEvent.selectOptions(key, "");
    expect(new URLSearchParams(window.location.search).has("api_key")).toBe(
      false,
    );
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Range" }),
      "7",
    );
    expect(window.location.search).toBe("?range=7");
    await waitFor(() =>
      expect(
        reads(fetchMock, "usage/daily").at(-1)?.searchParams.has("api_key_id"),
      ).toBe(false),
    );

    act(() =>
      window.history.pushState(
        null,
        "",
        "/usage?api_key=retired%2F2026&range=mtd",
      ),
    );
    expect(key).toHaveValue("retired/2026");
    await waitFor(() =>
      expect(
        reads(fetchMock, "usage/daily").at(-1)?.searchParams.get("api_key_id"),
      ).toBe("retired/2026"),
    );
    expect(screen.getByRole("combobox", { name: "Range" })).toHaveValue("mtd");
  });

  it("keeps principal rollups separate when their key field is empty", async () => {
    const rows = [
      { ...daily[0], principal_id: "principal_one", api_key_id: "", cost: 2 },
      { ...daily[0], principal_id: "principal_two", api_key_id: "", cost: 3 },
      { ...daily[0], principal_id: null, api_key_id: "apikey_ci01", cost: 1 },
    ];
    const fetchMock = stubGatewayFetch((_method, rest) =>
      rest.endsWith("/api_keys")
        ? Response.json(KEYS)
        : rest === "usage/daily"
          ? Response.json({ data: rows })
          : undefined,
    );
    renderPage(<UsagePage />);
    await userEvent.selectOptions(
      await screen.findByRole("combobox", { name: "Group by" }),
      "principal_id",
    );
    expect(document.querySelectorAll("[data-group]")).toHaveLength(3);
    expect(
      document.querySelector("[data-group=principal_one] [data-cost]"),
    ).toHaveAttribute("data-cost", "2");
    expect(
      document.querySelector("[data-group=principal_two] [data-cost]"),
    ).toHaveAttribute("data-cost", "3");
    expect(
      document.querySelector("[data-group=apikey_ci01]"),
    ).toHaveTextContent("ci-deploy");
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Principal" }),
      "principal_two",
    );
    await waitFor(() =>
      expect(
        reads(fetchMock, "usage/daily")
          .at(-1)
          ?.searchParams.get("principal_id"),
      ).toBe("principal_two"),
    );
  });

  it("sums the rollups into tiles, a bar a day, and a table by model", async () => {
    stub();
    renderPage(<UsagePage />);
    const requests = daily.reduce((n, r) => n + r.requests, 0);
    const cost = daily.reduce((n, r) => n + r.cost, 0);
    await waitFor(() =>
      expect(document.querySelector("[data-requests]")).toHaveAttribute(
        "data-requests",
        String(requests),
      ),
    );
    expect(
      Number(document.querySelector("[data-cost]")?.getAttribute("data-cost")),
    ).toBeCloseTo(cost);
    // Thirty days, those without traffic drawn as zero.
    expect(screen.getAllByRole("listitem")).toHaveLength(30);
    const table = document.querySelector("table[data-by=alias]")!;
    expect(
      [...table.querySelectorAll("[data-group]")].map((r) =>
        r.getAttribute("data-group"),
      ),
    ).toEqual(
      expect.arrayContaining(["agent-default", "deepseek-flash", "minimax-m3"]),
    );
  });

  it("shows the UTC day, every legend group and a separate daily total on hover", async () => {
    vi.setSystemTime(new Date("2026-11-24T12:00:00Z"));
    window.history.replaceState(null, "", "/usage?range=7");
    const rows = [
      { ...daily[0], day: "2026-11-22", alias: "deepseek-flash", cost: 0.08 },
      { ...daily[0], day: "2026-11-22", alias: "glm-5.3-flash", cost: 0.0031 },
      { ...daily[0], day: "2026-11-23", alias: "kimi-k3", cost: 0.06 },
    ];
    stubGatewayFetch((_method, rest) =>
      rest === "usage/daily" ? Response.json({ data: rows }) : undefined,
    );
    renderPage(<UsagePage />);
    const plot = await screen.findByRole("list", { name: "Cost per day" });
    const hover = (day: string) =>
      userEvent.hover(plot.querySelector(`[data-day="${day}"]`)!);
    await hover("2026-11-22");
    const tip = screen.getByRole("tooltip");
    expect(tip.querySelector("time")).toHaveTextContent("Nov 22 (UTC)");
    expect(
      Array.from(tip.querySelectorAll("tbody tr"), (row) => [
        row.querySelector("th")?.textContent,
        row.querySelector("data")?.value,
      ]),
    ).toEqual([
      ["deepseek-flash", "0.08"],
      ["kimi-k3", "0"],
      ["glm-5.3-flash", "0.0031"],
    ]);
    expect(tip.querySelector("tfoot data")).toHaveAttribute(
      "value",
      String(0.08 + 0.0031),
    );
    expect(within(tip).getByText("Total")).toBeVisible();
    await hover("2026-11-24");
    expect(tip.querySelector("time")).toHaveAttribute("datetime", "2026-11-24");
    expect(Array.from(tip.querySelectorAll("data"), (v) => v.value)).toEqual([
      "0",
      "0",
      "0",
      "0",
    ]);
  });

  it("preserves a daily segment when its group's costs offset across days", async () => {
    vi.setSystemTime(new Date("2026-03-03T12:00:00Z"));
    window.history.replaceState(null, "", "/usage?range=7");
    const rows = [
      { ...daily[0], day: "2026-03-01", alias: "ranked", cost: 3 },
      { ...daily[0], day: "2026-03-01", alias: "offset", cost: 2 },
      { ...daily[0], day: "2026-03-02", alias: "offset", cost: -2 },
      { ...daily[0], day: "2026-03-02", alias: "ranked", cost: 3 },
      { ...daily[0], day: "2026-03-03", alias: "credit", cost: -1 },
    ];
    stubGatewayFetch((_method, rest) =>
      rest === "usage/daily" ? Response.json({ data: rows }) : undefined,
    );
    renderPage(<UsagePage />);
    const bars = await screen.findByRole("list", { name: "Cost per day" });
    const day = bars.querySelector('[data-day="2026-03-01"]')!;
    expect(day).toHaveAttribute("data-cost", "5");
    expect(
      Array.from(day.querySelectorAll("[data-series-cost]"), (part) =>
        part.getAttribute("data-series-cost"),
      ),
    ).toEqual(["3", "2"]);
    expect(screen.getByLabelText("Cost series")).toHaveTextContent("Other");
    expect(screen.getByLabelText("Cost series")).toHaveTextContent(
      "Net after credits",
    );
    const mixed = bars.querySelector<HTMLElement>('[data-day="2026-03-02"]')!;
    expect(mixed).toHaveAttribute("data-cost", "1");
    expect(mixed.querySelector("[data-net-cost]")).toHaveAttribute(
      "data-net-cost",
      "1",
    );
    expect(mixed.querySelector("[data-series-cost]")).toBeNull();
    expect(mixed).toHaveAccessibleName(/ranked 3\.00, Other -2\.00/);
    act(() => mixed.focus());
    const tip = screen.getByRole("tooltip");
    expect(
      within(tip).getByRole("row", { name: /Other/ }).querySelector("data"),
    ).toHaveAttribute("value", "-2");
    expect(tip.querySelector("tfoot data")).toHaveAttribute("value", "1");
    expect(
      bars.querySelector('[data-day="2026-03-03"] [data-net-cost]'),
    ).toHaveAttribute("data-net-cost", "-1");
  });

  // A read can name thousands of keys or models; a row for each would stall
  // the page (PR #223 review).
  it("probe: shows the 100 costliest groups, and says how many more there are", async () => {
    const many = Array.from({ length: 150 }, (_, i) => ({
      ...daily[0],
      alias: `model-${i}`,
      cost: i,
    }));
    stubGatewayFetch((_method, rest) =>
      rest.endsWith("/api_keys")
        ? Response.json(KEYS)
        : rest === "usage/daily"
          ? Response.json({ data: many })
          : undefined,
    );
    renderPage(<UsagePage />);
    await waitFor(() =>
      expect(document.querySelector("[data-hidden-groups]")).toHaveAttribute(
        "data-hidden-groups",
        "50",
      ),
    );
    const shown = document.querySelectorAll(
      "table[data-by=alias] [data-group]",
    );
    expect(shown).toHaveLength(100);
    expect(shown[0]).toHaveAttribute("data-group", "model-149");
    const legend = screen.getByLabelText("Cost series");
    expect(legend).toHaveTextContent("Other");
    const parts = Array.from(
      document.querySelectorAll("[data-series-cost]"),
      (el) => Number(el.getAttribute("data-series-cost")),
    );
    expect(parts).toEqual([149, 148, 147, 146, 145, (144 * 145) / 2]);
    expect(parts.reduce((total, value) => total + value, 0)).toBe(
      (149 * 150) / 2,
    );
  });

  // Cache writes have a price of their own (deployments.go cache_write), so
  // the overview counts them beside cache reads (PR #223 review).
  it("probe: counts cache writes beside cache reads", async () => {
    const written = daily.map((r) => ({ ...r, cache_write_tokens: 1000 }));
    stubGatewayFetch((_method, rest) =>
      rest.endsWith("/api_keys")
        ? Response.json(KEYS)
        : rest === "usage/daily"
          ? Response.json({ data: written })
          : undefined,
    );
    renderPage(<UsagePage />);
    await waitFor(() =>
      expect(document.querySelector("[data-cache-write]")).toHaveAttribute(
        "data-cache-write",
        String(1000 * written.length),
      ),
    );
    expect(
      screen.getByRole("columnheader", { name: "Cache write" }),
    ).toBeInTheDocument();
  });

  // Next.js supports Chrome 111 and Safari 16.4, which have no Map.groupBy
  // (PR #223 review).
  it("probe: renders in a browser without Map.groupBy", async () => {
    const groupBy = Map.groupBy;
    // @ts-expect-error -- the browsers the probe stands for lack it
    delete Map.groupBy;
    try {
      stub();
      renderPage(<UsagePage />);
      await waitFor(() =>
        expect(screen.getAllByRole("listitem").length).toBeGreaterThan(0),
      );
      expect(
        document.querySelector("[data-group=agent-default]"),
      ).not.toBeNull();
    } finally {
      Map.groupBy = groupBy;
    }
  });

  it("keeps legacy key names when grouping by principal", async () => {
    stub();
    renderPage(<UsagePage />);
    await userEvent.selectOptions(
      await screen.findByRole("combobox", { name: "Group by" }),
      "principal_id",
    );
    const row = await waitFor(() => {
      const r = document.querySelector("[data-group=apikey_ci01]");
      expect(r).not.toBeNull();
      return r!;
    });
    await waitFor(() => expect(row).toHaveTextContent("ci-deploy"));
  });

  it("sends a filter it is given, and leaves an unset one out", async () => {
    const fetchMock = stub();
    renderPage(<UsagePage />);
    await screen.findByRole("table");
    await waitFor(() =>
      expect(
        screen.getByRole("option", { name: "agent-default" }),
      ).toBeInTheDocument(),
    );
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Model" }),
      "agent-default",
    );
    await waitFor(() =>
      expect(
        reads(fetchMock, "usage/daily").at(-1)?.searchParams.get("alias"),
      ).toBe("agent-default"),
    );
    // The gateway refuses a blank parameter, so none is ever sent.
    for (const url of reads(fetchMock, "usage/daily"))
      for (const [, value] of url.searchParams) expect(value).not.toBe("");
  });

  // Usage outlives a model deleted since; the gateway still filters by its
  // name (PR #223 review).
  it("probe: filters by a model the catalog no longer has", async () => {
    const retired = { ...daily[0], alias: "retired-model" };
    const fetchMock = stubGatewayFetch((_method, rest) =>
      rest.endsWith("/api_keys")
        ? Response.json(KEYS)
        : rest === "usage/daily"
          ? Response.json({ data: [...daily, retired] })
          : undefined,
    );
    renderPage(<UsagePage />);
    const model = await screen.findByRole("combobox", { name: "Model" });
    await waitFor(() =>
      expect(
        within(model).getByRole("option", { name: "retired-model" }),
      ).toBeInTheDocument(),
    );
    await userEvent.selectOptions(model, "retired-model");
    await waitFor(() =>
      expect(
        reads(fetchMock, "usage/daily").at(-1)?.searchParams.get("alias"),
      ).toBe("retired-model"),
    );
    expect(model).toHaveValue("retired-model");
  });

  it("probe: stands in for the page on a console that runs without a gateway", async () => {
    stubGatewayFetch(() =>
      Response.json(
        { type: "error", error: { type: "not_found_error", message: "x" } },
        { status: 404 },
      ),
    );
    renderPage(<UsagePage />);
    expect(await screen.findByTestId("unavailable-surface")).toHaveAttribute(
      "data-surface",
      "usage",
    );
  });
});

describe("Usage requests", () => {
  it("retains the credential beside the stored principal and filters by principal", async () => {
    const fetchMock = stubGatewayFetch((_method, rest) =>
      rest === "usage/requests"
        ? Response.json({
            data: [
              {
                ...ledger[0],
                principal_id: "principal_one",
                api_key_id: "apikey_ci01",
              },
            ],
            has_more: false,
          })
        : rest.endsWith("/api_keys")
          ? Response.json(KEYS)
          : undefined,
    );
    renderPage(<UsageRequestsPage />);
    await waitFor(() =>
      expect(
        document.querySelector("[data-principal-id=principal_one]"),
      ).toBeInTheDocument(),
    );
    expect(
      document.querySelector("[data-api-key-id=apikey_ci01]"),
    ).toHaveTextContent("ci-deploy");
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Principal" }),
      "principal_one",
    );
    await waitFor(() =>
      expect(
        reads(fetchMock, "usage/requests")
          .at(-1)
          ?.searchParams.get("principal_id"),
      ).toBe("principal_one"),
    );
  });
  it("lists the ledger newest first, linking each session", async () => {
    navigation.pathname = "/usage/requests";
    stub();
    renderPage(<UsageRequestsPage />);
    const first = ledger[0];
    const row = (
      await screen.findAllByText(first.alias, { selector: "span" })
    )[0].closest("tr")!;
    expect(within(row).getByRole("link").getAttribute("href")).toBe(
      `/workspaces/default/sessions/${first.session_id}`,
    );
    const statuses = [...document.querySelectorAll("[data-status]")].map((s) =>
      s.getAttribute("data-status"),
    );
    expect(statuses).toEqual(ledger.map((r) => String(r.status)));
    expect(screen.getByRole("link", { name: "Requests" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  // Cache tokens are priced apart from input (PR #223 review).
  it("probe: shows a cached call's cache tokens, and none on an uncached one", async () => {
    navigation.pathname = "/usage/requests";
    const cached = ledger.find((r) => (r.cache_read_tokens ?? 0) > 0)!;
    const plain = {
      ...cached,
      id: cached.id + 1000,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
    };
    stubGatewayFetch((_method, rest) =>
      rest.endsWith("/api_keys")
        ? Response.json(KEYS)
        : rest === "usage/requests"
          ? Response.json({ data: [plain, cached], has_more: false })
          : undefined,
    );
    renderPage(<UsageRequestsPage />);
    const cell = await waitFor(() => {
      const c = document.querySelector(
        `[data-cache-read="${cached.cache_read_tokens}"]`,
      );
      expect(c).not.toBeNull();
      return c!;
    });
    expect(cell.childNodes).toHaveLength(2);
    // Two zero counts add no line, and no stray "0" either.
    expect(
      document.querySelector('[data-cache-read="0"]')!.childNodes,
    ).toHaveLength(1);
  });

  it("filters by a session from the URL", async () => {
    navigation.pathname = "/usage/requests";
    window.history.replaceState(
      null,
      "",
      `/usage/requests?session_id=${ledger[0].session_id}`,
    );
    const fetchMock = stub();
    renderPage(<UsageRequestsPage />);
    await waitFor(() =>
      expect(
        reads(fetchMock, "usage/requests")[0]?.searchParams.get("session_id"),
      ).toBe(ledger[0].session_id),
    );
    expect(screen.getByLabelText("Session ID")).toHaveValue(
      ledger[0].session_id,
    );
  });

  // The Requests tab changes only the query string, which keeps the page
  // mounted (PR #223 review).
  it("probe: follows the URL when its session changes on a mounted page", async () => {
    navigation.pathname = "/usage/requests";
    window.history.replaceState(
      null,
      "",
      `/usage/requests?session_id=${ledger[0].session_id}`,
    );
    const fetchMock = stub();
    const page = (
      <QueryClientProvider client={new QueryClient()}>
        <UsageRequestsPage />
      </QueryClientProvider>
    );
    render(page);
    await screen.findByDisplayValue(ledger[0].session_id!);
    act(() => window.history.pushState(null, "", "/usage/requests"));
    await waitFor(() =>
      expect(screen.getByLabelText("Session ID")).toHaveValue(""),
    );
    await waitFor(() =>
      expect(
        reads(fetchMock, "usage/requests")
          .at(-1)
          ?.searchParams.has("session_id"),
      ).toBe(false),
    );
  });

  // The id is matched whole; a read per keystroke would find nothing
  // (PR #223 review).
  it("probe: applies a typed session on Enter, not on each keystroke", async () => {
    navigation.pathname = "/usage/requests";
    const fetchMock = stub();
    renderPage(<UsageRequestsPage />);
    await screen.findAllByRole("row");
    const reads0 = reads(fetchMock, "usage/requests").length;
    const id = ledger[0].session_id!;
    await userEvent.type(screen.getByLabelText("Session ID"), id);
    expect(reads(fetchMock, "usage/requests")).toHaveLength(reads0);
    await userEvent.keyboard("{Enter}");
    await waitFor(() =>
      expect(
        reads(fetchMock, "usage/requests")
          .at(-1)
          ?.searchParams.get("session_id"),
      ).toBe(id),
    );
    expect(reads(fetchMock, "usage/requests")).toHaveLength(reads0 + 1);
  });

  it("loads older rows from before the last one shown", async () => {
    navigation.pathname = "/usage/requests";
    const fetchMock = stubGatewayFetch((_method, rest, url) => {
      if (rest.endsWith("/api_keys")) return Response.json(KEYS);
      if (rest !== "usage/requests") return undefined;
      const before = url.searchParams.get("before");
      return Response.json(
        before
          ? { data: ledger.slice(2), has_more: false }
          : { data: ledger.slice(0, 2), has_more: true },
      );
    });
    renderPage(<UsageRequestsPage />);
    await userEvent.click(
      await screen.findByRole("button", { name: "Load older" }),
    );
    await waitFor(() =>
      expect(document.querySelectorAll("[data-status]")).toHaveLength(
        ledger.length,
      ),
    );
    expect(
      reads(fetchMock, "usage/requests").at(-1)?.searchParams.get("before"),
    ).toBe(String(ledger[1].id));
    expect(screen.queryByRole("button", { name: "Load older" })).toBeNull();
  });

  // TanStack keeps the loaded pages beside the error (PR #223 review).
  it("probe: keeps the loaded rows when an older page fails", async () => {
    navigation.pathname = "/usage/requests";
    stubGatewayFetch((_method, rest, url) => {
      if (rest.endsWith("/api_keys")) return Response.json(KEYS);
      if (rest !== "usage/requests") return undefined;
      return url.searchParams.get("before")
        ? Response.json(
            {
              type: "error",
              error: { type: "api_error", message: "ledger read failed" },
            },
            { status: 500 },
          )
        : Response.json({ data: ledger.slice(0, 2), has_more: true });
    });
    renderPage(<UsageRequestsPage />);
    await userEvent.click(
      await screen.findByRole("button", { name: "Load older" }),
    );
    expect(await screen.findByText(/ledger read failed/)).toBeInTheDocument();
    expect(document.querySelectorAll("[data-status]")).toHaveLength(2);
    expect(
      screen.getByRole("button", { name: "Load older" }),
    ).toBeInTheDocument();
  });
});
