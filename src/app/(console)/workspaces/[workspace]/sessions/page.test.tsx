import { withTestSession } from "@/../test/session-fixture";
import { useTestSearchParams } from "@/../test/search-params";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import SessionsPage from "./page";
import type { Session } from "@/lib/platform/types";

const pushSpy = vi.fn();
vi.mock("@/components/console/session-inspector", () => ({
  SessionInspector: ({ id }: { id: string }) => (
    <section aria-label="Session details" data-session-id={id} />
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: pushSpy,
    back: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
  }),
  usePathname: () => "/workspaces/default/sessions",
  useSearchParams: () => useTestSearchParams(),
}));

// Minimal harness for base-ui's portal Select (status-filter.test.tsx pattern).
vi.mock("@/components/ui/select", async () => {
  const React = await vi.importActual<typeof import("react")>("react");
  interface CtxShape {
    value: string | string[];
    onValueChange: (value: string | string[]) => void;
  }
  const Ctx = React.createContext<CtxShape>({
    value: "",
    onValueChange: () => {},
  });
  return {
    Select: ({
      value,
      onValueChange,
      children,
    }: CtxShape & { children?: React.ReactNode }) =>
      React.createElement(
        Ctx.Provider,
        { value: { value, onValueChange } },
        children,
      ),
    SelectTrigger: (props: {
      children?: React.ReactNode;
      "aria-label"?: string;
    }) =>
      React.createElement(
        "button",
        { type: "button", "aria-label": props["aria-label"] },
        props.children,
      ),
    SelectValue: () => {
      const ctx = React.useContext(Ctx);
      return React.createElement(
        "span",
        { "data-testid": "select-value" },
        ctx.value,
      );
    },
    SelectContent: ({ children }: { children?: React.ReactNode }) =>
      React.createElement("div", null, children),
    SelectItem: ({
      value,
      children,
    }: {
      value: string;
      children?: React.ReactNode;
    }) => {
      const ctx = React.useContext(Ctx);
      return React.createElement(
        "button",
        {
          type: "button",
          onClick: () =>
            ctx.onValueChange(
              Array.isArray(ctx.value)
                ? ctx.value.includes(value)
                  ? ctx.value.filter((item) => item !== value)
                  : [...ctx.value, value]
                : value,
            ),
        },
        children,
      );
    },
  };
});

const session = (over: Partial<Session> & { id: string }): Session => ({
  type: "session",
  agent: {
    type: "agent",
    id: "agt_1",
    version: 2,
    name: "Support bot",
    model: { id: "claude-sonnet-4-8" },
    system: "",
    description: "",
    tools: [],
    mcp_servers: [],
    skills: [],
    multiagent: null,
  },
  environment_id: "env_1",
  status: "running",
  title: "Nightly run",
  metadata: {},
  usage: {
    input_tokens: 1234,
    output_tokens: 567,
    cache_read_input_tokens: 89,
    cache_creation: {
      ephemeral_1h_input_tokens: 0,
      ephemeral_5m_input_tokens: 0,
    },
  },
  stats: { active_seconds: 0, duration_seconds: 0 },
  outcome_evaluations: [],
  resources: [],
  vault_ids: [],
  deployment_id: null,
  created_at: "2026-08-01T09:12:00Z",
  updated_at: "2026-08-01T10:00:00Z",
  archived_at: null,
  ...over,
});

const json = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });

function stubFetch(
  handler: (
    url: URL,
    init?: RequestInit,
  ) => Response | Promise<Response> | undefined,
  agentsHandler: (url: URL) => Response = () => json({ data: [] }),
) {
  const fetchMock = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://console.test");
      if (url.pathname === "/api/organizations/default/proxy/v1/deployments")
        return json({ data: [] });
      if (url.pathname.endsWith("/session_creators")) return json({ data: [] });
      // The agent-filter options query rides along on every mount.
      if (url.pathname === "/api/organizations/default/proxy/v1/agents")
        return agentsHandler(url);
      const response = handler(url, init);
      if (!response) throw new Error(`unmatched fetch: ${url.pathname}`);
      return response;
    },
  );
  vi.stubGlobal("fetch", withTestSession(fetchMock));
  return fetchMock;
}

/** URLs of the session-list fetches only, options traffic excluded. */
function sessionUrls(fetchMock: ReturnType<typeof stubFetch>): URL[] {
  return fetchMock.mock.calls
    .map((call) => new URL(String(call[0]), "http://console.test"))
    .filter(
      (url) =>
        url.pathname ===
        "/api/console/organizations/default/workspaces/default/sessions",
    );
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <SessionsPage />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("SessionsPage", () => {
  it("distinguishes an exact match outside the list from a missing ID and restores filters on reset", async () => {
    const hidden = session({ id: "sesn_direct", title: "Direct lookup" });
    const current = session({ id: "sesn_list", title: "Listed session" });
    const fetchMock = stubFetch((url) => {
      if (url.searchParams.get("id") === "sesn_direct")
        return json({ data: [hidden] });
      if (url.searchParams.get("id") === "sesn_absent")
        return json({ data: [] });
      return json({ data: [current] });
    });
    renderPage();
    await screen.findByRole("link", { name: "Listed session" });
    const lookup = screen.getByRole("textbox", { name: "Find session by ID" });
    fireEvent.change(lookup, { target: { value: hidden.id } });
    await screen.findByRole("link", { name: "Direct lookup" });
    expect(screen.queryByRole("link", { name: "Listed session" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Reset" }));
    await screen.findByRole("link", { name: "Listed session" });
    fireEvent.change(lookup, { target: { value: "sesn_absent" } });
    await screen.findByText("No matching sessions");
    expect(
      fetchMock.mock.calls.some(
        ([url]) =>
          new URL(String(url), "http://console.test").searchParams.get("id") ===
          "sesn_absent",
      ),
    ).toBe(true);
  });

  it("updates the page selection, restores partial selection, and archives only the requested rows", async () => {
    const first = session({ id: "sesn_one", status: "idle", title: "First" });
    const second = session({ id: "sesn_two", status: "idle", title: "Second" });
    const archived: string[] = [];
    stubFetch((url, init) => {
      if (init?.method === "POST" && url.pathname.endsWith("/archive")) {
        const id = url.pathname.split("/").at(-2)!;
        archived.push(id);
        return json({ ...first, archived_at: "2026-11-28T10:00:00Z" });
      }
      return json({ data: [first, second] });
    });
    renderPage();
    await screen.findByRole("link", { name: "First" });
    const all = screen.getByRole("checkbox", { name: "Select all rows" });
    const one = screen.getByRole("checkbox", { name: "Select " + first.id });
    const two = screen.getByRole("checkbox", { name: "Select " + second.id });
    await userEvent.click(all);
    expect(one).toBeChecked();
    expect(two).toBeChecked();
    await userEvent.click(two);
    expect(all).toBePartiallyChecked();
    await userEvent.click(
      screen.getByRole("button", { name: "Clear selection" }),
    );
    expect(one).not.toBeChecked();
    await userEvent.click(one);
    await userEvent.click(screen.getByRole("button", { name: "Archive" }));
    const dialog = screen.getByRole("dialog", { name: "Archive 1 session?" });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Archive sessions" }),
    );
    await waitFor(() => expect(one).not.toBeChecked());
    expect(archived).toEqual([first.id]);
    expect(two).not.toBeChecked();
  });

  it("loads archived and unarchived terminated sessions for the shared All URL", async () => {
    window.history.replaceState(
      null,
      "",
      "/workspaces/default/sessions?status=all",
    );
    const ended = session({
      id: "sesn_failed",
      title: "Ended by failure",
      status: "terminated",
    });
    const archived = session({
      id: "sesn_archived",
      title: "Archived run",
      status: "terminated",
      archived_at: "2026-08-10T00:00:00Z",
    });
    const fetchMock = stubFetch((url) =>
      json({
        data: [ended, archived].filter(
          (row) =>
            url.searchParams.getAll("statuses").includes(row.status) &&
            (!row.archived_at ||
              url.searchParams.get("include_archived") === "true"),
        ),
      }),
    );
    renderPage();
    expect(await screen.findByText("Ended by failure")).toBeVisible();
    expect(screen.getByText("Archived run")).toBeVisible();
    expect(sessionUrls(fetchMock)[0].searchParams.getAll("statuses")).toEqual([
      "running",
      "idle",
      "rescheduling",
      "terminated",
    ]);
  });

  it("reads a shared opaque page cursor before making the first list request", async () => {
    const cursor = "next/row+=end";
    window.history.replaceState(
      null,
      "",
      "/workspaces/default/sessions?page=" + encodeURIComponent(cursor),
    );
    const fetchMock = stubFetch((url) =>
      json({
        data: [
          session({
            id: "sesn_row",
            title:
              url.searchParams.get("page") === cursor
                ? "Second page"
                : "First page",
          }),
        ],
      }),
    );
    renderPage();
    expect(await screen.findByText("Second page")).toBeVisible();
    expect(sessionUrls(fetchMock)).toHaveLength(1);
  });

  it("does not offer a detail link for a row from the preceding cursor", async () => {
    let release!: (result: Response) => void;
    const held = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const first = session({ id: "sesn_first", title: "Previous cursor" });
    const second = session({ id: "sesn_second", title: "Current cursor" });
    const requests = stubFetch((url) =>
      url.searchParams.has("page")
        ? held
        : json({ data: [first], next_page: "second" }),
    );
    renderPage();
    await screen.findByRole("link", { name: first.title });
    await userEvent.click(screen.getByRole("button", { name: "Next page" }));
    await waitFor(() =>
      expect(
        sessionUrls(requests).some(
          (url) => url.searchParams.get("page") === "second",
        ),
      ).toBe(true),
    );
    try {
      expect(screen.queryByRole("link", { name: first.title })).toBeNull();
    } finally {
      release(json({ data: [second] }));
    }
    await screen.findByRole("link", { name: second.title });
  });

  it("shows skeleton rows while the list loads", () => {
    vi.stubGlobal(
      "fetch",
      withTestSession(vi.fn(() => new Promise<Response>(() => {}))),
    );
    const { container } = renderPage();
    expect(screen.getByText("Sessions")).toBeInTheDocument();
    expect(container.querySelectorAll("tbody tr")).toHaveLength(3);
  });

  it("surfaces the platform error envelope", async () => {
    stubFetch(() =>
      json(
        {
          type: "error",
          error: { type: "api_error", message: "sessions down" },
        },
        500,
      ),
    );
    renderPage();
    expect(await screen.findByText("sessions down")).toBeInTheDocument();
  });

  it("hides the surface when the deployment does not implement it", async () => {
    stubFetch(() =>
      json(
        {
          type: "error",
          error: {
            type: "not_found_error",
            message: "Not found",
          },
        },
        404,
      ),
    );
    renderPage();
    const standIn = await screen.findByTestId("unavailable-surface");
    expect(standIn.getAttribute("data-surface")).toBe("sessions");
    expect(screen.queryByTestId("error-state")).toBeNull();
    // Nothing left to act on a surface the platform does not serve.
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("shows the empty state with a create CTA when there are no sessions", async () => {
    stubFetch(() => json({ data: [] }));
    renderPage();
    expect(await screen.findByText("No sessions yet")).toBeInTheDocument();
    await userEvent.click(
      screen.getAllByRole("button", { name: /Create session/ })[1],
    );
    expect(
      await screen.findByRole("heading", { name: "Create session" }),
    ).toBeInTheDocument();
    expect(pushSpy).not.toHaveBeenCalled();
  });

  it("renders session rows and selects the inspector without navigation", async () => {
    stubFetch(() =>
      json({
        data: [
          session({ id: "sess_1" }),
          session({
            id: "sess_2",
            title: "",
            status: "idle",
            archived_at: "2026-07-01T00:00:00Z",
          }),
        ],
      }),
    );
    renderPage();

    expect(await screen.findByText("Nightly run")).toBeInTheDocument();
    // Scope to the table — the mocked filter dropdown also renders status names.
    const table = within(screen.getByRole("table"));
    expect(table.getByText("Untitled")).toBeInTheDocument();
    expect(table.getByText("running")).toBeInTheDocument();
    expect(table.getByText("idle")).toBeInTheDocument();
    expect(table.getByText("archived")).toBeInTheDocument();
    expect(table.getAllByText("Support bot · v2")).toHaveLength(2);
    expect(
      table.getByRole("columnheader", { name: "Cost" }),
    ).toBeInTheDocument();
    expect(
      table.getByRole("columnheader", { name: "Created by" }),
    ).toBeInTheDocument();

    expect(table.getByRole("link", { name: "Nightly run" })).toHaveAttribute(
      "href",
      "/workspaces/default/sessions/sess_1",
    );
    await userEvent.click(
      table.getAllByRole("button", { name: "Quickview" })[0],
    );
    expect(location.search).toBe("?session=sess_1");
    expect(
      screen.getByRole("region", { name: "Session details" }),
    ).toHaveAttribute("data-session-id", "sess_1");
    expect(pushSpy).not.toHaveBeenCalled();
  });

  it("opens the create dialog from the header action", async () => {
    stubFetch(() => json({ data: [] }));
    renderPage();
    await userEvent.click(
      screen.getByRole("button", { name: /Create session/ }),
    );
    expect(
      await screen.findByRole("heading", { name: "Create session" }),
    ).toBeInTheDocument();
    expect(pushSpy).not.toHaveBeenCalled();
  });

  it("filters by status and resets the page cursor", async () => {
    const fetchMock = stubFetch(() =>
      json({ data: [session({ id: "sess_1" })] }),
    );
    renderPage();
    await screen.findByText("Nightly run");

    // Status option buttons come from the mocked Select items.
    await userEvent.click(
      screen.getAllByRole("button", { name: "Rescheduling" })[0],
    );
    await waitFor(() => expect(sessionUrls(fetchMock)).toHaveLength(2));
    const url = sessionUrls(fetchMock)[1];
    expect(url.searchParams.getAll("statuses")).toEqual(["running", "idle"]);
    expect(url.searchParams.get("page")).toBeNull();
  });

  it("filters by agent (archived included) and resets the page cursor", async () => {
    const fetchMock = stubFetch(
      () => json({ data: [session({ id: "sess_1" })] }),
      (url) => {
        expect(url.searchParams.get("include_archived")).toBe("true");
        expect(url.searchParams.get("limit")).toBe("100");
        return json({
          data: [
            {
              id: "agt_live",
              name: "Deep researcher",
              archived_at: null,
            },
            {
              id: "agt_old",
              name: "Retired agent",
              archived_at: "2026-08-01T00:00:00Z",
            },
          ],
        });
      },
    );
    renderPage();
    await screen.findByText("Nightly run");

    const option = await screen.findByRole("button", {
      name: /Retired agent/,
    });
    expect(within(option).getByText("archived")).toBeInTheDocument();
    await userEvent.click(option);
    await waitFor(() =>
      expect(
        sessionUrls(fetchMock).some(
          (url) => url.searchParams.get("agent_id") === "agt_old",
        ),
      ).toBe(true),
    );
  });

  it("surfaces an agent-options load failure with a retry", async () => {
    let failures = 0;
    const fetchMock = stubFetch(
      () => json({ data: [] }),
      () => {
        failures++;
        return failures === 1
          ? json(
              {
                type: "error",
                error: { type: "api_error", message: "agents down" },
              },
              500,
            )
          : json({
              data: [{ id: "agt_1", name: "Back online", archived_at: null }],
            });
      },
    );
    renderPage();

    expect(
      await screen.findByText(/agent options failed to load/),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "retry" }));
    expect(
      await screen.findByRole("button", { name: "Back online" }),
    ).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalled();
  });

  it("shows the truncation note when the agent options cap is hit", async () => {
    stubFetch(
      () => json({ data: [] }),
      () =>
        json({
          data: [{ id: "agt_1", name: "Repeating", archived_at: null }],
          next_page: "tok_more",
        }),
    );
    renderPage();
    expect(
      await screen.findByText("options truncated at 1000 agents"),
    ).toBeInTheDocument();
  });

  it("filters by created preset with a created_at[gte] bound", async () => {
    const fetchMock = stubFetch(() => json({ data: [] }));
    renderPage();
    await screen.findByText("No sessions yet");

    await userEvent.click(
      screen.getAllByRole("button", { name: "Last 7 days" })[0],
    );
    await waitFor(() => {
      const bounded = sessionUrls(fetchMock).find((url) =>
        url.searchParams.get("created_at[gte]"),
      );
      expect(bounded).toBeDefined();
      const gte = Date.parse(bounded!.searchParams.get("created_at[gte]")!);
      expect(gte).toBeGreaterThan(Date.now() - 8 * 86_400_000);
      expect(gte).toBeLessThan(Date.now() - 6 * 86_400_000);
    });
  });

  it("pages both directions with the wire's prev/next cursors", async () => {
    const fetchMock = stubFetch(() =>
      json({
        data: [session({ id: "sess_1" })],
        next_page: "tok_next",
        prev_page: "tok_prev",
      }),
    );
    renderPage();
    await screen.findByText("Nightly run");

    await userEvent.click(screen.getByRole("button", { name: "Next page" }));
    await waitFor(() => expect(sessionUrls(fetchMock)).toHaveLength(2));
    expect(sessionUrls(fetchMock)[1].searchParams.get("page")).toBe("tok_next");

    await userEvent.click(
      screen.getByRole("button", { name: "Previous page" }),
    );
    await waitFor(() => expect(sessionUrls(fetchMock)).toHaveLength(3));
    expect(sessionUrls(fetchMock)[2].searchParams.get("page")).toBe("tok_prev");
  });

  it("probe: lists a session whose usage counters are missing or non-finite", async () => {
    // Same violated contract as the detail page's probes: the list read
    // `s.usage.input_tokens.toLocaleString()` unguarded, so one broken row
    // took the whole table down (plan 04 slice 2).
    stubFetch(() =>
      json({
        data: [
          session({
            id: "sess_1",
            title: "Broken usage",
            usage: undefined as unknown as Session["usage"],
          }),
          session({
            id: "sess_2",
            title: "Overflowed usage",
            usage: {
              ...session({ id: "x" }).usage,
              input_tokens: JSON.parse('{"n":1e400}').n as number,
            },
          }),
        ],
        next_page: null,
      }),
    );
    renderPage();

    // Both rows render, and neither claims a counter it does not have: the
    // attribute is absent rather than carrying a made-up value.
    expect(await screen.findByText("Broken usage")).toBeInTheDocument();
    expect(screen.getByText("Overflowed usage")).toBeInTheDocument();
    expect(screen.getAllByTitle("Session list cost unavailable")).toHaveLength(
      2,
    );
    expect(document.body.textContent).not.toMatch(/∞|NaN/);
  });
  it("keeps the initial empty state when only sorting changes", async () => {
    stubFetch(() => json({ data: [] }));
    renderPage();
    await screen.findByText("No sessions yet");
    await userEvent.click(
      screen.getByRole("button", { name: "Created: newest first" }),
    );
    expect(screen.getByText("No sessions yet")).toBeInTheDocument();
    expect(screen.queryByText("No matching sessions")).not.toBeInTheDocument();
  });
});
