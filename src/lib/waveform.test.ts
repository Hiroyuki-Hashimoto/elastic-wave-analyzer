import { describe, expect, it } from "vitest";
import type { RawWaveform } from "../types";
import {
  buildDisplayWaveform,
  buildValidatedRaw,
  RAW_WAVEFORM_ERRORS,
  resampleOnto,
  validateTrim,
  type DisplayTransformSettings,
} from "./waveform";

/** Build a baseline DisplayTransformSettings object with test overrides. */
function makeSettings(
  overrides: Partial<DisplayTransformSettings> = {},
): DisplayTransformSettings {
  return {
    amplitudeGain: 1,
    offsetEnabled: false,
    trimEnabled: false,
    trimStartUs: 0,
    trimEndUs: 10,
    lpfEnabled: false,
    lpfCutoffKHz: 50,
    ...overrides,
  };
}

describe("buildValidatedRaw", () => {
  it("wraps valid strictly increasing arrays into a RawWaveform", () => {
    const raw = buildValidatedRaw("sample.csv", [0, 1, 2], [0, 0.5, 1], [1, 0, -1]);
    expect(raw).toEqual({
      fileName: "sample.csv",
      timeUs: [0, 1, 2],
      transmitterVRaw: [0, 0.5, 1],
      receiverVRaw: [1, 0, -1],
    });
  });

  it("throws when fewer than two data points are provided", () => {
    expect(() => buildValidatedRaw("empty.csv", [], [], [])).toThrow(
      RAW_WAVEFORM_ERRORS.few,
    );
    expect(() => buildValidatedRaw("single.csv", [0], [1], [2])).toThrow(
      RAW_WAVEFORM_ERRORS.few,
    );
  });

  it("throws when channel lengths do not match the time array", () => {
    expect(() => buildValidatedRaw("tx.csv", [0, 1, 2], [0, 1], [0, 1, 2])).toThrow(
      RAW_WAVEFORM_ERRORS.few,
    );
    expect(() => buildValidatedRaw("rx.csv", [0, 1, 2], [0, 1, 2], [0, 1])).toThrow(
      RAW_WAVEFORM_ERRORS.few,
    );
  });

  it("throws when time contains duplicate values", () => {
    expect(() => buildValidatedRaw("dup.csv", [0, 1, 1, 2], [0, 0, 0, 0], [0, 0, 0, 0])).toThrow(
      RAW_WAVEFORM_ERRORS.monotonic,
    );
  });

  it("throws when time decreases", () => {
    expect(() => buildValidatedRaw("dec.csv", [0, 2, 1], [0, 0, 0], [0, 0, 0])).toThrow(
      RAW_WAVEFORM_ERRORS.monotonic,
    );
  });
});

describe("resampleOnto", () => {
  it("copies exact grid hits directly", () => {
    const out = resampleOnto([0, 2, 4], [0, 2, 4], [10, 20, 30]);
    expect(out).toEqual([10, 20, 30]);
  });

  it("linearly interpolates midpoints between bracketing samples", () => {
    // At t = 1 and t = 3, linear midpoint between (0, 10)-(2, 20)-(4, 40) is 15 and 30.
    const out = resampleOnto([1, 3], [0, 2, 4], [10, 20, 40]);
    expect(out).toEqual([15, 30]);
  });

  it("returns null for query times outside the previous trace span", () => {
    const out = resampleOnto([-1, 0, 1, 2, 3], [0, 2], [10, 20]);
    expect(out).toEqual([null, 10, 15, 20, null]);
  });

  it("returns all nulls for empty input arrays", () => {
    expect(resampleOnto([], [0, 1], [1, 2])).toEqual([]);
    expect(resampleOnto([0, 1], [], [])).toEqual([null, null]);
  });

  it("returns all nulls when previous time and value lengths mismatch", () => {
    expect(resampleOnto([0, 1, 2], [0, 2], [10])).toEqual([null, null, null]);
  });
});

describe("buildDisplayWaveform", () => {
  it("scales TX by amplitudeGain without scaling RX", () => {
    const raw: RawWaveform = {
      fileName: "gain.csv",
      timeUs: [0, 1, 2],
      transmitterVRaw: [1, -2, 3],
      receiverVRaw: [4, -5, 6],
    };
    const display = buildDisplayWaveform(raw, makeSettings({ amplitudeGain: 2.5 }));
    expect(display.transmitterV).toEqual([2.5, -5, 7.5]);
    expect(display.receiverV).toEqual([4, -5, 6]);
  });

  it("subtracts the raw first sample baseline even when trim removes that sample", () => {
    const raw: RawWaveform = {
      fileName: "offset-trim.csv",
      timeUs: [0, 1, 2, 3],
      transmitterVRaw: [1, 2, 4, 6],
      receiverVRaw: [10, 12, 15, 19],
    };
    const display = buildDisplayWaveform(
      raw,
      makeSettings({
        amplitudeGain: 2,
        offsetEnabled: true,
        trimEnabled: true,
        trimStartUs: 2,
        trimEndUs: 3,
      }),
    );
    // Raw first TX baseline is 1 * 2 = 2 V; raw first RX baseline is 10 V.
    expect(display.timeUs).toEqual([2, 3]);
    expect(display.transmitterV).toEqual([6, 10]);
    expect(display.receiverV).toEqual([5, 9]);
  });

  it("applies trim with inclusive [trimStartUs, trimEndUs] boundaries", () => {
    const raw: RawWaveform = {
      fileName: "trim.csv",
      timeUs: [0, 1, 2, 3, 4],
      transmitterVRaw: [0, 1, 2, 3, 4],
      receiverVRaw: [10, 11, 12, 13, 14],
    };
    const display = buildDisplayWaveform(
      raw,
      makeSettings({ trimEnabled: true, trimStartUs: 1, trimEndUs: 3 }),
    );
    expect(display.timeUs).toEqual([1, 2, 3]);
    expect(display.transmitterV).toEqual([1, 2, 3]);
    expect(display.receiverV).toEqual([11, 12, 13]);
  });

  it("returns empty arrays when trim excludes every sample", () => {
    const raw: RawWaveform = {
      fileName: "all-trimmed.csv",
      timeUs: [0, 1, 2],
      transmitterVRaw: [1, 2, 3],
      receiverVRaw: [4, 5, 6],
    };
    const display = buildDisplayWaveform(
      raw,
      makeSettings({ trimEnabled: true, trimStartUs: 10, trimEndUs: 20 }),
    );
    expect(display).toEqual({ timeUs: [], transmitterV: [], receiverV: [] });
  });

  it("smooths RX when lpfEnabled is true without altering TX", () => {
    // 1 us spacing -> fs = 1 MHz (Nyquist = 500 kHz), so 50 kHz cutoff strongly attenuates the burst.
    // Zero edges prevent odd-reflection padding in filtfilt from introducing boundary overshoot.
    const timeUs = Array.from({ length: 16 }, (_, i) => i);
    const burst = [0, 0, 0, 0, 1, -1, 1, -1, 1, -1, 1, -1, 0, 0, 0, 0];
    const raw: RawWaveform = {
      fileName: "lpf.csv",
      timeUs,
      transmitterVRaw: burst,
      receiverVRaw: burst,
    };

    const display = buildDisplayWaveform(
      raw,
      makeSettings({ lpfEnabled: true, lpfCutoffKHz: 50 }),
    );

    expect(display.transmitterV).toEqual(burst);
    const rawMaxAbs = Math.max(...burst.map(Math.abs));
    const filteredMaxAbs = Math.max(...display.receiverV.map(Math.abs));
    expect(filteredMaxAbs).toBeLessThan(rawMaxAbs);
  });
});

describe("validateTrim", () => {
  it("returns null when trim is disabled even if start >= end", () => {
    expect(
      validateTrim(makeSettings({ trimEnabled: false, trimStartUs: 5, trimEndUs: 5 })),
    ).toBeNull();
    expect(
      validateTrim(makeSettings({ trimEnabled: false, trimStartUs: 10, trimEndUs: 5 })),
    ).toBeNull();
  });

  it("returns null when trim is enabled and start < end", () => {
    expect(
      validateTrim(makeSettings({ trimEnabled: true, trimStartUs: 1, trimEndUs: 5 })),
    ).toBeNull();
  });

  it("returns an error message when trim is enabled and start >= end", () => {
    expect(
      validateTrim(makeSettings({ trimEnabled: true, trimStartUs: 5, trimEndUs: 5 })),
    ).toBe("Trim start must be earlier than trim end (µs).");
    expect(
      validateTrim(makeSettings({ trimEnabled: true, trimStartUs: 6, trimEndUs: 5 })),
    ).toBe("Trim start must be earlier than trim end (µs).");
  });
});
