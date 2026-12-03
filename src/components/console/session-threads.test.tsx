import { withTestSession } from "@/../test/session-fixture";
import "@testing-library/jest-dom/vitest";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SessionThreadPreview } from "./session-thread-preview";
import { SessionThreads } from "./session-threads";
import { PlatformError } from "@/lib/platform/http";
import type { SessionThread } from "@/lib/platform/types";
import { neverRunThread } from "../../../test/mock-platform/fixtures.mjs";

const usage = {
  input_tokens: 12,
  output_tokens: 3,
  cache_read_input_tokens: 0,
  cache_creation: {
    ephemeral_1h_input_tokens: 0,
    ephemeral_5m_input_tokens: 0,
  },
};

const thread = (
  id: string,
  parent_thread_id: string | null,
): SessionThread => ({
  id,
  type: "session_thread",
  session_id: "sess_1",
  parent_thread_id,
  agent: {
    id: `agent_${id}`,
    type: "agent",
    version: 2,
    name: parent_thread_id ? "Worker" : "Coordinator",
    description: "",
    model: { id: "claude-sonnet-4-8" },
    system: "",
    tools: [],
    mcp_servers: [],
    skills: [],
  },
  status: "idle",
  usage,
  stats: { active_seconds: 1, duration_seconds: 4, startup_seconds: 1 },
  created_at: "2026-09-01T00:00:00Z",
  updated_at: "2026-09-01T00:00:04Z",
  archived_at: null,
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("selects a child thread and archives an idle child", async () => {
  const fetchMock = vi.fn<
    (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
  >(
    async () =>
      new Response(JSON.stringify(thread("sthr_child", "sthr_primary")), {
        headers: { "content-type": "application/json" },
      }),
  );
  vi.stubGlobal("fetch", withTestSession(fetchMock));
  const onSelect = vi.fn();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={client}>
      <SessionThreads
        threads={[
          thread("sthr_primary", null),
          thread("sthr_child", "sthr_primary"),
        ]}
        error={null}
        loading={false}
        selectedId={null}
        onSelect={onSelect}
      />
    </QueryClientProvider>,
  );
  const tokens = document.querySelector(
    '[data-thread-id="sthr_primary"] [data-usage-state]',
  );
  expect(tokens).toHaveAttribute("data-usage-state", "reported");
  expect(tokens).toHaveAttribute("data-input-tokens", "12");
  expect(tokens).toHaveAttribute("data-output-tokens", "3");

  await user.click(screen.getByRole("button", { name: "Child thread Worker" }));
  expect(onSelect).toHaveBeenCalledWith("sthr_child");

  expect(screen.queryByRole("button", { name: /Archive/ })).toBeNull();
  await user.click(
    screen.getByRole("button", { name: "Primary thread Coordinator" }),
  );
  expect(onSelect).toHaveBeenLastCalledWith(null);
  render(
    <QueryClientProvider client={client}>
      <SessionThreadPreview
        thread={thread("sthr_child", "sthr_primary")}
        parent={thread("sthr_primary", null)}
        onSelectThread={onSelect}
        events={[]}
        onSelectEvent={() => {}}
      />
    </QueryClientProvider>,
  );
  await user.click(screen.getByRole("button", { name: "Coordinator" }));
  expect(onSelect).toHaveBeenLastCalledWith("sthr_primary");
  await user.click(screen.getByText("Thread API response"));
  await user.click(
    screen.getByRole("button", { name: "Archive thread Worker" }),
  );
  await user.click(screen.getByRole("button", { name: "Archive thread" }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  const [url, init] = fetchMock.mock.calls[0];
  expect(String(url)).toBe(
    "/api/organizations/default/proxy/v1/sessions/sess_1/threads/sthr_child/archive",
  );
  expect(init?.method).toBe("POST");
});

it("renders a never-run thread's null usage as pending instead of throwing", () => {
  vi.stubGlobal("fetch", withTestSession(vi.fn()));
  const fresh = neverRunThread as SessionThread;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SessionThreads
        threads={[fresh]}
        error={null}
        loading={false}
        selectedId={null}
        onSelect={() => {}}
      />
      <SessionThreadPreview
        thread={fresh}
        events={[]}
        onSelectEvent={() => {}}
      />
    </QueryClientProvider>,
  );

  const tokens = document.querySelector(
    `[data-thread-id="${fresh.id}"] [data-usage-state]`,
  );
  expect(tokens).toHaveAttribute("data-usage-state", "pending");
  expect(tokens).not.toHaveAttribute("data-input-tokens");
  expect(tokens).not.toHaveAttribute("data-output-tokens");
  // The one assertion on this cell's human string; everything else reads the
  // attribute (.harness/rules/ui-evidence.md's derived-state rule).
  expect(tokens).toHaveTextContent(/^—$/);

  const preview = screen.getByRole("region", { name: "Thread details" });
  expect(preview).toHaveAttribute("data-usage-state", "pending");
  expect(preview.querySelector("[data-input-tokens]")).toBeNull();
  expect(preview.querySelector("[data-output-tokens]")).toBeNull();
});

it.each([404, 501])("hides the optional surface on HTTP %s", (status) => {
  vi.stubGlobal("fetch", withTestSession(vi.fn()));
  const client = new QueryClient();
  const { container } = render(
    <QueryClientProvider client={client}>
      <SessionThreads
        threads={[]}
        error={
          new PlatformError(status, {
            type: "error",
            error: { type: "invalid_request_error", message: "unsupported" },
          })
        }
        loading={false}
        selectedId={null}
        onSelect={() => {}}
      />
    </QueryClientProvider>,
  );
  expect(container).toBeEmptyDOMElement();
});
