"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { chartSeriesColor } from "@/lib/chart-colors";
import { cn } from "@/lib/utils";
import { costText, dayLabel } from "./usage-bits";

/**
 * A round axis top and step: 1, 2, 2.5 or 5 times a power of ten, ≤ 4 steps.
 * A tick has the decimals a multiple of the step needs, and below a step of 1
 * at least a cost's two: a 0.025 step is not labelled "0.03".
 */
export function niceScale(max: number): {
  top: number;
  step: number;
  decimals: number;
} {
  if (max <= 0) return { top: 1, step: 0.25, decimals: 2 };
  const raw = max / 4;
  const exp = Math.floor(Math.log10(raw));
  const m = [1, 2, 2.5, 5].find((m) => m * 10 ** exp >= raw) ?? 10;
  const step = m * 10 ** exp;
  // toPrecision drops the binary residue: 3 × 0.2 is 0.6000000000000001.
  const top = Number((Math.ceil(max / step) * step).toPrecision(12));
  const decimals = Math.max(
    step < 1 ? 2 : 0,
    -exp + (m === 2.5 ? 1 : m === 10 ? -1 : 0),
  );
  return { top, step, decimals };
}

export type CostSeries = { name: string; index: number | null };
type CostDay = { day: string; cost: number; parts: number[] };

export function CostChart({
  days,
  series,
}: {
  days: CostDay[];
  series: CostSeries[];
}) {
  const [hoveredDay, setHoveredDay] = useState<string>();
  const [focusedDay, setFocusedDay] = useState<string>();
  const active = days.findIndex((d) => d.day === (hoveredDay ?? focusedDay));
  const day = days[active];
  const tooltipId = useId();
  const plotRef = useRef<HTMLDivElement>(null);
  const columnRef = useRef<HTMLDivElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const plot = plotRef.current;
    const column = columnRef.current;
    const tip = tooltipRef.current;
    if (!plot || !column || !tip) return;
    const position = () => {
      const bounds = plot.getBoundingClientRect();
      const lane = column.getBoundingClientRect();
      const { width, height } = tip.getBoundingClientRect();
      const before = lane.left - bounds.left;
      const after = bounds.right - lane.right;
      // Leave a strip at the baseline to reach days behind a side card.
      const below =
        Math.max(before, after) < width || height + 24 > bounds.height;
      tip.toggleAttribute("data-below", below);
      if (below) {
        const centered = before + (lane.width - width) / 2;
        tip.style.left = `${Math.max(0, Math.min(centered, bounds.width - width))}px`;
      } else {
        tip.style.left = `${after >= width ? lane.right - bounds.left : before - width}px`;
      }
    };
    position();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(position);
    observer.observe(plot);
    observer.observe(tip);
    return () => observer.disconnect();
  }, [active, days.length]);
  const open = active >= 0;
  useEffect(() => {
    if (!open) return;
    function dismiss(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setHoveredDay(undefined);
        setFocusedDay(undefined);
      }
    }
    window.addEventListener("keydown", dismiss);
    return () => window.removeEventListener("keydown", dismiss);
  }, [open]);
  // A positive stack cannot show a credit. Mark that day's net and keep each
  // signed contribution in the accessible label and tooltip.
  const netBars = days.map((day) => day.parts.some((value) => value < 0));
  const { top, step, decimals } = niceScale(
    Math.max(0, ...days.map((d) => d.cost)),
  );
  const ticks = Array.from(
    { length: Math.round(top / step) + 1 },
    (_, i) => i * step,
  );
  // At most five day labels, whole weeks apart: thirteen weekly labels
  // overlapped across a phone's 90 days (PR #223 review).
  const every = 7 * Math.ceil(days.length / 35);
  const label = (i: number) =>
    [
      `${dayLabel(days[i].day)}: ${costText(days[i].cost)}`,
      ...days[i].parts.flatMap((value, j) =>
        value !== 0 ? [series[j].name + " " + costText(value)] : [],
      ),
    ].join(", ");
  return (
    <figure className="mb-4 rounded-lg border bg-card px-3.5 pt-3 pb-1.5">
      <figcaption className="pb-1 text-section leading-5 font-medium">
        Cost per day
      </figcaption>
      <div
        className="relative mt-2 mb-7 ml-10"
        onMouseLeave={() => setHoveredDay(undefined)}
      >
        <div className="@container relative h-64">
          {/* Recessive grid: hairlines and muted labels behind the bars. */}
          {ticks.map((t) => (
            <div
              key={t}
              className="absolute inset-x-0 border-t border-border/60"
              style={{ bottom: `${(t / top) * 100}%` }}
              aria-hidden
            >
              <span className="absolute -top-2 -left-10 w-8 text-right text-fine text-muted-foreground tabular-nums">
                {t.toFixed(decimals)}
              </span>
            </div>
          ))}
          <div
            ref={plotRef}
            role="list"
            aria-label="Cost per day"
            className="absolute inset-0 flex items-end"
          >
            {days.map((d, i) => (
              <div
                key={d.day}
                ref={i === active ? columnRef : undefined}
                role="listitem"
                tabIndex={0}
                aria-label={label(i)}
                aria-describedby={i === active ? tooltipId : undefined}
                data-day={d.day}
                data-cost={d.cost}
                className={cn(
                  "relative flex h-full min-w-0 flex-1 items-end justify-center focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-solid focus-visible:outline-ring",
                  i === active && "bg-foreground/5 dark:bg-foreground/10",
                )}
                onMouseEnter={() => setHoveredDay(d.day)}
                onFocus={() => {
                  setFocusedDay(d.day);
                  setHoveredDay(undefined);
                }}
                onBlur={() => setFocusedDay(undefined)}
              >
                <div
                  data-net-cost={netBars[i] ? d.cost : undefined}
                  className={cn(
                    "flex w-[56%] max-w-12 flex-col-reverse overflow-hidden rounded-t-[4px]",
                    netBars[i] &&
                      "border border-dashed border-muted-foreground bg-muted",
                  )}
                  style={{
                    height:
                      d.cost > 0 || netBars[i]
                        ? `max(1px, ${(d.cost / top) * 100}%)`
                        : 0,
                  }}
                >
                  {!netBars[i] &&
                    d.parts.map(
                      (cost, j) =>
                        cost > 0 && (
                          <span
                            key={j}
                            data-series={j}
                            data-series-cost={cost}
                            style={{
                              flexGrow: cost / d.cost,
                              backgroundColor: chartSeriesColor(
                                series[j].index,
                              ),
                            }}
                          />
                        ),
                    )}
                </div>
                {i % every === 0 && (
                  <span
                    className={cn(
                      "absolute -bottom-5 text-fine whitespace-nowrap text-muted-foreground",
                      i === 0
                        ? "left-0"
                        : i + every >= days.length
                          ? "right-0"
                          : "left-1/2 hidden -translate-x-1/2",
                      i % (2 * every) === 0
                        ? "@min-[10rem]:block"
                        : "@min-[16rem]:block",
                    )}
                    aria-hidden
                    data-axis-day={d.day}
                  >
                    {dayLabel(d.day)}
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
        {day && (
          <div
            id={tooltipId}
            ref={tooltipRef}
            role="tooltip"
            onMouseEnter={() => setHoveredDay(day.day)}
            className="absolute top-0 z-10 w-max max-w-[min(100%,20rem)] rounded-lg border bg-popover p-2 text-compact leading-4 text-popover-foreground shadow-lg tabular-nums data-below:relative data-below:mt-7"
          >
            <time
              dateTime={day.day}
              className="mb-1 block text-xs text-muted-foreground"
            >
              {dayLabel(day.day)} (UTC)
            </time>
            <table className="w-full text-left">
              <tbody>
                {series.map((group, i) => (
                  <tr key={i}>
                    <td className="w-px pr-2">
                      <i
                        aria-hidden
                        className="block size-2.5 rounded-[2px]"
                        style={{
                          backgroundColor: chartSeriesColor(group.index),
                        }}
                      />
                    </td>
                    <td className="w-px py-1 pr-2">
                      <data value={day.parts[i]}>{costText(day.parts[i])}</data>
                    </td>
                    <th
                      scope="row"
                      className="font-normal wrap-anywhere text-muted-foreground"
                    >
                      {group.name}
                    </th>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t">
                <tr>
                  <td />
                  <td className="pt-2 pr-2">
                    <data value={day.cost}>{costText(day.cost)}</data>
                  </td>
                  <th
                    scope="row"
                    className="pt-2 font-normal text-muted-foreground"
                  >
                    Total
                  </th>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </div>
      {series.length > 0 && (
        <div
          aria-label="Cost series"
          className="my-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground"
        >
          {series.map((group, i) => (
            <span className="inline-flex min-w-0 items-center gap-1.5" key={i}>
              <i
                data-series={i}
                className="size-2.5 shrink-0 rounded-[2px]"
                style={{ backgroundColor: chartSeriesColor(group.index) }}
              />
              <span className="break-all">{group.name}</span>
            </span>
          ))}
          {netBars.includes(true) && (
            <span className="inline-flex items-center gap-1.5">
              <i
                aria-hidden
                className="size-2.5 rounded-[2px] border border-dashed border-muted-foreground bg-muted"
              />
              Net after credits
            </span>
          )}
        </div>
      )}
    </figure>
  );
}
