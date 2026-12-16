// @vitest-environment node
import { expect, it } from "vitest";
import type { TestInfo } from "@playwright/test";
import { version } from "@playwright/test/package.json";
import { protectFailureDiagnostics } from "../test/native/failure-guard";

function fixture() {
  const serialized: unknown[] = [];
  const info = {
    errors: [],
    _addStep(_data: unknown, _parent: unknown) {
      void _data;
      void _parent;
      return { complete: (result: unknown) => serialized.push(result) };
    },
    _failWithError: (error: unknown) => serialized.push(error),
  };
  return { info, serialized };
}

it("native failure guard refuses an unverified version or missing serialization hook", () => {
  const { info, serialized } = fixture();
  for (const unverified of ["1.65.0", "1.65.1", "1.65.2", "1.65.3", "1.66.1"]) {
    expect(() =>
      protectFailureDiagnostics(info as unknown as TestInfo, unverified),
    ).toThrow("verified Playwright 1.66.0");
  }
  for (const name of ["_addStep", "_failWithError"]) {
    expect(() =>
      protectFailureDiagnostics(
        { ...info, [name]: undefined } as unknown as TestInfo,
        version,
      ),
    ).toThrow("verified Playwright 1.66.0");
  }
  expect(serialized).toEqual([]);
});

it.each([
  ["api01", "API"],
  ["env01", "environment"],
])(
  "native failure guard protects %s soft, aggregate and non-Error diagnostics before serialization",
  (prefix, label) => {
    const { info, serialized } = fixture();
    protectFailureDiagnostics(info as unknown as TestInfo, version);
    const marker = ["sk", "map", prefix, "synthetic"].join("-");
    const failure = Object.assign(new Error(`ordinary detail ${marker}`), {
      matcherResult: {
        ariaSnapshot: `heading: ordinary detail\ntext: ${marker}`,
      },
    });
    const step = info._addStep({ title: "ordinary step" }, undefined);
    step.complete({ softError: failure });
    // Check before _failWithError sees the same object through the aggregate.
    expect(failure.matcherResult.ariaSnapshot).toBe(
      `heading: ordinary detail\ntext: [REDACTED issued ${label} key]`,
    );
    info._failWithError(
      new AggregateError([failure], `ordinary aggregate ${marker}`, {
        cause: failure,
      }),
    );
    info._failWithError({ raw_key: marker });
    const text = serialized.map((value) => JSON.stringify(value)).join("\n");
    expect(text.includes(marker)).toBe(false);
    expect(failure.message).toBe(
      `ordinary detail [REDACTED issued ${label} key]`,
    );
    expect(serialized).toHaveLength(3);
  },
);

it("native failure guard refuses an incompatible step before completion", () => {
  const { info } = fixture();
  info._addStep = function (_data, _parent) {
    void _data;
    void _parent;
    return { complete: undefined } as never;
  };
  protectFailureDiagnostics(info as unknown as TestInfo, version);
  expect(() => info._addStep({ title: "ordinary step" }, undefined)).toThrow(
    "cannot protect this Playwright step",
  );
});
