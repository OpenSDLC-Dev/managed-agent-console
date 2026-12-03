import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
import {
  DebugRow,
  EventDetailPanel,
  IdleBand,
  TranscriptRow,
  TranscriptCard,
  StreamingPreview,
} from "./event-row";
import { eventSearchText } from "@/lib/session-trace/summary";
import type { SessionEvent } from "@/lib/platform/types";

const ev = (type: string, extra?: object): SessionEvent =>
  ({
    id: "sevt_1",
    type,
    processed_at: "2026-08-02T09:12:00Z",
    ...extra,
  }) as SessionEvent;

const renderRow = (event: SessionEvent, approvalPending = false) =>
  render(<TranscriptRow event={event} approvalPending={approvalPending} />);

it("shows start-only thinking without invented duration or an inspectable event", () => {
  const { rerender } = render(
    <StreamingPreview
      preview={{ id: "thinking", type: "agent.thinking", parts: [] }}
      actor="Alpha"
    />,
  );
  const preview = screen.getByTestId("preview-row");
  expect(preview).toHaveAttribute("data-event-id", "thinking");
  expect(preview).toHaveTextContent("Thinking…");
  expect(preview.querySelector("[data-duration-ms]")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
  rerender(
    <StreamingPreview
      preview={{
        id: "message",
        type: "agent.message",
        parts: ["<script>literal</script>"],
      }}
      actor="Beta"
    />,
  );
  expect(preview).toHaveAttribute("data-event-id", "message");
  expect(preview.querySelector("[data-event-actor]")).toHaveAttribute(
    "data-event-actor",
    "Beta",
  );
  expect(preview).toHaveTextContent("<script>literal</script>");
  expect(preview.querySelector("script")).toBeNull();
});

it("renders persisted plain-string user messages without changing the raw event", async () => {
  const event = ev("user.message", {
    content: "First line\n<script>literal text</script>",
  });
  const select = vi.fn();
  const card = render(
    <TranscriptCard event={event} actor="User" onSelect={select} />,
  );
  expect(screen.getByTestId("event-row")).toHaveTextContent(
    "<script>literal text</script>",
  );
  expect(document.querySelector("script")).toBeNull();
  expect(eventSearchText(event)).toContain("<script>literal text</script>");
  card.unmount();
  render(<EventDetailPanel event={event} onClose={vi.fn()} />);
  expect(screen.getByTestId("event-detail")).toHaveTextContent(
    "<script>literal text</script>",
  );
  expect(event.content).toBe("First line\n<script>literal text</script>");
});

describe("TranscriptRow", () => {
  it("renders the timestamp, type badge, and data attributes", () => {
    renderRow(ev("user.message", { content: [{ type: "text", text: "hi" }] }));
    const row = screen.getByTestId("event-row");
    expect(row).toHaveAttribute("data-event-type", "user.message");
    expect(screen.getByText("Aug 2, 2026, 09:12")).toBeInTheDocument();
    const badge = row
      .querySelector('[data-event-domain="user"]')!
      .closest('[data-slot="badge"]')!;
    // One flex item keeps the namespace and its dotted suffix together.
    expect(badge.childNodes).toHaveLength(1);
    expect(badge.firstChild?.textContent).toBe("user.message");
    expect(screen.getByText("hi")).toBeInTheDocument();
  });

  it("renders an em dash when processed_at is null", () => {
    renderRow(ev("user.message", { processed_at: null, content: [] }));
    expect(screen.getByText("—")).toBeInTheDocument();
  });

  it.each([
    ["agent.message", "bg-secondary"],
    ["session.status_idle", "text-muted-foreground"],
    ["span.model_request_end", "border-dashed"],
  ])("styles the %s type badge by domain", (type, expectedClass) => {
    renderRow(ev(type));
    const badge = screen
      .getByTestId("event-row")
      .querySelector("[data-event-domain]")
      ?.closest('[data-slot="badge"]');
    expect(badge).toHaveTextContent(type);
    expect(badge).toHaveClass(expectedClass);
  });

  it("styles agent.thinking summaries as italic muted text", () => {
    renderRow(
      ev("agent.thinking", { content: [{ type: "text", text: "hmm" }] }),
    );
    expect(screen.getByText("hmm").className).toContain("italic");
  });

  it("shows the approval badge only while the call is awaiting confirmation", () => {
    renderRow(
      ev("agent.tool_use", {
        name: "bash",
        input: {},
        evaluated_permission: "ask",
      }),
      true,
    );
    expect(screen.getByText("needs approval")).toBeInTheDocument();
    cleanup();
    renderRow(
      ev("agent.tool_use", {
        name: "bash",
        input: {},
        evaluated_permission: "ask",
      }),
    );
    expect(screen.queryByText("needs approval")).toBeNull();
  });

  it("flags an errored tool result", () => {
    renderRow(ev("agent.tool_result", { content: null, is_error: true }));
    expect(screen.getByText("error")).toBeInTheDocument();
  });

  it("labels an event emitted by a child thread", () => {
    renderRow(
      ev("agent.tool_use", {
        name: "bash",
        input: {},
        session_thread_id: "sthr_child",
        agent_name: "Research worker",
      }),
    );
    expect(screen.getByTitle("sthr_child")).toHaveTextContent(
      "Research worker",
    );
  });

  it("marks an unknown type's summary as the JSON payload preview", () => {
    renderRow(
      ev("wire.future_event", {
        description: "Produce a survey.",
        max_iterations: 3,
      }),
    );
    const preview = screen.getByTestId("unknown-event-payload");
    expect(preview.textContent).toContain('"description":"Produce a survey."');
    expect(preview.textContent).toContain('"max_iterations":3');
  });

  it("reports selection via aria-expanded and calls onSelect on click", async () => {
    const onSelect = vi.fn();
    render(
      <TranscriptRow
        event={ev("user.message", { content: [] })}
        selected={false}
        onSelect={onSelect}
      />,
    );
    const row = screen.getByTestId("event-row");
    expect(row).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(row);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("renders the offset and paired span duration in the trailing column", () => {
    render(
      <TranscriptRow
        event={ev("span.model_request_end")}
        offset="0:09"
        durationMs={3_000}
      />,
    );
    expect(screen.getByTitle("since session creation")).toHaveTextContent(
      "0:09",
    );
    // The duration's raw value is the assertion; `durationLabel`'s output has
    // its own test in timing.test.ts (.harness/rules/ui-evidence.md's data-* convention).
    expect(screen.getByTitle("model request duration")).toHaveAttribute(
      "data-duration-ms",
      "3000",
    );
  });

  it("omits the trailing column without offset or duration", () => {
    renderRow(ev("user.message", { content: [] }));
    expect(screen.queryByTitle("since session creation")).toBeNull();
    expect(screen.queryByTitle("model request duration")).toBeNull();
  });
});

describe("DebugRow", () => {
  it("renders the event verbatim as JSON", () => {
    const { container } = render(
      <DebugRow
        event={ev("agent.tool_use", { name: "bash", input: { command: "ls" } })}
      />,
    );
    const row = screen.getByTestId("debug-row");
    expect(row).toHaveAttribute("data-event-type", "agent.tool_use");
    const raw = container.querySelector("pre")?.textContent ?? "";
    expect(raw).toContain('"id": "sevt_1"');
    expect(raw).toContain('"command": "ls"');
  });
});

describe("EventDetailPanel", () => {
  const renderPanel = (
    event: SessionEvent,
    over?: {
      offset?: string;
      durationMs?: number;
      approvalPending?: boolean;
      onClose?: () => void;
    },
  ) =>
    render(
      <EventDetailPanel
        event={event}
        offset={over?.offset}
        durationMs={over?.durationMs}
        approvalPending={over?.approvalPending}
        onClose={over?.onClose ?? (() => {})}
      />,
    );

  it("renders full message text without truncation", () => {
    const text = `first line\n${"x".repeat(400)}`;
    renderPanel(ev("agent.message", { content: [{ type: "text", text }] }));
    const panel = screen.getByTestId("event-detail");
    expect(panel).toHaveAttribute("aria-label", "Event details");
    expect(panel.textContent).toContain("x".repeat(400));
  });

  it("renders non-text blocks as labelled JSON", () => {
    renderPanel(
      ev("user.message", {
        content: [{ type: "image", source: { type: "url" } }],
      }),
    );
    expect(screen.getByText("[image]")).toBeInTheDocument();
  });

  it("renders the tool name and input JSON section", () => {
    const { container } = renderPanel(
      ev("agent.tool_use", {
        name: "bash",
        input: { command: "ls" },
        evaluated_permission: "ask",
      }),
    );
    expect(screen.getByText("bash")).toBeInTheDocument();
    expect(screen.getByText("Input")).toBeInTheDocument();
    expect(screen.queryByText("needs approval")).toBeNull();
    expect(container.textContent).toContain('"command": "ls"');
  });

  it("marks a selected event only when it is still awaiting approval", () => {
    renderPanel(
      ev("agent.tool_use", {
        name: "bash",
        input: {},
        evaluated_permission: "ask",
      }),
      { approvalPending: true },
    );
    expect(screen.getByText("needs approval")).toBeVisible();
  });

  it("renders the tokens line for a span end", () => {
    renderPanel(
      ev("span.model_request_end", {
        model_usage: {
          input_tokens: 1,
          output_tokens: 2,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 3,
          speed: null,
        },
      }),
    );
    expect(screen.getByText("1 in · 2 out · 3 cache read")).toBeInTheDocument();
  });

  it("falls back to the summary for status-like events and flags errors", () => {
    renderPanel(
      ev("session.error", {
        error: { type: "api_error", message: "boom" },
        is_error: true,
      }),
    );
    // Badge and summary both say error-ish things; the summary is "boom".
    expect(screen.getByText("boom")).toBeInTheDocument();
    expect(screen.getByText("error")).toBeInTheDocument();
  });

  it("shows the timing chips and closes via the close button", async () => {
    const onClose = vi.fn();
    renderPanel(ev("span.model_request_end"), {
      offset: "0:09",
      durationMs: 3000,
      onClose,
    });
    expect(screen.getByTitle("since session creation")).toHaveTextContent(
      "0:09",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Close event details" }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("always offers the raw event and copies it as JSON", async () => {
    const writeText = vi.fn(async () => {});
    // defineProperty escapes vi.unstubAllGlobals — restore the descriptor
    // by hand so the mock cannot leak into later tests.
    const original = Object.getOwnPropertyDescriptor(
      window.navigator,
      "clipboard",
    );
    Object.defineProperty(window.navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    onTestFinished(() => {
      if (original) {
        Object.defineProperty(window.navigator, "clipboard", original);
      } else {
        delete (window.navigator as { clipboard?: unknown }).clipboard;
      }
    });
    renderPanel(ev("session.status_running"));
    expect(screen.getByText("Raw event")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Copy JSON/ }));
    expect(writeText).toHaveBeenCalledWith(
      expect.stringContaining('"type": "session.status_running"'),
    );
    expect(await screen.findByText("Copied")).toBeInTheDocument();
  });
});

describe("IdleBand", () => {
  it("carries the idle interval it renders", () => {
    // The value is the assertion; `durationLabel`'s output is asserted once,
    // in timing.test.ts (.harness/rules/ui-evidence.md's data-* convention).
    render(<IdleBand ms={25_000} />);
    const band = screen.getByTestId("idle-band");
    expect(band).toHaveAttribute("data-idle-ms", "25000");
    expect(band).toHaveTextContent("Session idle ·");
  });
});

it.each(["sent", "received"])(
  "renders a thread message %s with its complete content and peer navigation",
  async (direction) => {
    const received = direction === "received";
    const select = vi.fn();
    render(
      <TranscriptCard
        actor="Coordinator"
        onSelect={vi.fn()}
        onSelectThread={select}
        threadNames={new Map([["sthr_peer", "Worker"]])}
        event={ev(`agent.thread_message_${direction}`, {
          content: [
            {
              type: "text",
              text: "Inspect this workspace.\nKeep the second line.",
            },
          ],
          [received ? "from_session_thread_id" : "to_session_thread_id"]:
            "sthr_peer",
        })}
      />,
    );
    expect(screen.getByTestId("event-row")).toHaveTextContent(
      "Keep the second line.",
    );
    await userEvent.click(
      screen.getByRole("button", {
        name: `${received ? "From" : "To"} Worker`,
      }),
    );
    expect(select).toHaveBeenCalledWith("sthr_peer");
  },
);
