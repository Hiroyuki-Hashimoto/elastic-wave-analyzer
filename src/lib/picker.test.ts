import { describe, expect, it } from "vitest";
import type { AnalysisResult, DisplayWaveform, PickerState } from "../types";
import {
  computeVelocityMps,
  crossCorrelateDeltaUs,
  emptyPickerState,
  findNearestSampleIndex,
  findReceiverPeakIndex,
  findTriggerPeakIndex,
  findTriggerStartByThreshold,
  isConfirmedResult,
  pickerStateFromResult,
  pickerToAnalysisResult,
} from "./picker";

/** Build a PickerState with all four picks populated at the given times (µs). */
function makeConfirmedState(
  triggerStartUs: number,
  triggerPeakUs: number,
  receiverStartUs: number,
  receiverPeakUs: number,
): PickerState {
  return {
    triggerStart: {
      axis: "trigger",
      kind: "start",
      index: 1,
      timeUs: triggerStartUs,
      voltage: 0.2,
    },
    triggerPeak: {
      axis: "trigger",
      kind: "peak",
      index: 2,
      timeUs: triggerPeakUs,
      voltage: 1.0,
    },
    receiverStart: {
      axis: "receiver",
      kind: "start",
      index: 5,
      timeUs: receiverStartUs,
      voltage: 0.1,
    },
    receiverPeak: {
      axis: "receiver",
      kind: "peak",
      index: 6,
      timeUs: receiverPeakUs,
      voltage: 0.8,
    },
    isConfirmed: true,
    isCanceled: false,
  };
}

describe("emptyPickerState", () => {
  it("returns all picks unset and both status flags false", () => {
    expect(emptyPickerState()).toEqual({
      triggerStart: null,
      triggerPeak: null,
      receiverStart: null,
      receiverPeak: null,
      isConfirmed: false,
      isCanceled: false,
    });
  });
});

describe("findNearestSampleIndex", () => {
  it("returns -1 for an empty time axis", () => {
    expect(findNearestSampleIndex([], 5)).toBe(-1);
  });

  it("returns the exact index when clickX matches a sample", () => {
    expect(findNearestSampleIndex([0, 2, 4, 6], 4)).toBe(2);
  });

  it("returns the closest index and keeps the earlier one on a tie", () => {
    // 2.9 is closer to 2 (dist 0.9) than to 4 (dist 1.1).
    expect(findNearestSampleIndex([0, 2, 4, 6], 2.9)).toBe(1);
    // 3 is equidistant from 2 and 4; strict < keeps index 1.
    expect(findNearestSampleIndex([0, 2, 4, 6], 3)).toBe(1);
  });
});

describe("findTriggerStartByThreshold", () => {
  it("returns -1 for empty input or non-finite threshold", () => {
    expect(findTriggerStartByThreshold([], 0.5)).toBe(-1);
    expect(findTriggerStartByThreshold([0, 1, 2], Number.NaN)).toBe(-1);
    expect(findTriggerStartByThreshold([0, 1, 2], Number.POSITIVE_INFINITY)).toBe(-1);
    expect(findTriggerStartByThreshold([0, 1, 2], Number.NEGATIVE_INFINITY)).toBe(-1);
  });

  it("returns the first sample at or above the threshold", () => {
    // Index 2 equals 0.5 exactly (>= triggers), index 3 exceeds it.
    expect(findTriggerStartByThreshold([0, 0.4, 0.5, 1.0], 0.5)).toBe(2);
  });

  it("returns -1 when no sample reaches the threshold", () => {
    expect(findTriggerStartByThreshold([0, 0.2, 0.4], 0.5)).toBe(-1);
  });
});

describe("findTriggerPeakIndex", () => {
  it("returns -1 for empty input", () => {
    expect(findTriggerPeakIndex([], 10, 1)).toBe(-1);
  });

  it("finds the first local maximum within the µs window", () => {
    const values = [0, 2, 1, 5, 1, 0];
    // halfW = round(1 / 1) = 1: index 1 is max over [0, 2].
    expect(findTriggerPeakIndex(values, 1, 1)).toBe(1);
    // halfW = round(2 / 1) = 2: index 1 sees 5 at index 3, so index 3 wins.
    expect(findTriggerPeakIndex(values, 2, 1)).toBe(3);
  });

  it("returns the first index of a plateau because comparisons use strict >", () => {
    expect(findTriggerPeakIndex([0, 5, 5, 0], 1, 1)).toBe(1);
    expect(findTriggerPeakIndex([3, 3, 3], 1, 1)).toBe(0);
  });

  it("clamps half-width to 1 when dTUs or peakWidthUs is invalid", () => {
    const values = [0, 2, 1, 5, 1, 0];
    // Invalid timing falls back to halfW = 1, matching the local peak at index 1.
    expect(findTriggerPeakIndex(values, 0, 1)).toBe(1);
    expect(findTriggerPeakIndex(values, -5, 1)).toBe(1);
    expect(findTriggerPeakIndex(values, 10, 0)).toBe(1);
    expect(findTriggerPeakIndex(values, 10, Number.NaN)).toBe(1);
  });
});

describe("findReceiverPeakIndex", () => {
  it("returns -1 for empty input or out-of-range startIndex", () => {
    expect(findReceiverPeakIndex([], 0, 1, 1)).toBe(-1);
    expect(findReceiverPeakIndex([0, 1, 2], -1, 1, 1)).toBe(-1);
    expect(findReceiverPeakIndex([0, 1, 2], 3, 1, 1)).toBe(-1);
  });

  it("falls back to startIndex at the array tail", () => {
    expect(findReceiverPeakIndex([0, 1, 0.5], 2, 1, 1)).toBe(2);
  });

  it("searches from startIndex onward and handles plateaus", () => {
    // Earlier peak at index 1 is ignored when starting at index 3.
    expect(findReceiverPeakIndex([0, 10, 0, 1, 4, 4, 1], 3, 1, 1)).toBe(4);
  });

  it("clamps invalid dTUs or peakWidthUs to a half-width of 1", () => {
    const values = [0, 2, 1, 5, 1, 0];
    expect(findReceiverPeakIndex(values, 0, 0, 1)).toBe(1);
    expect(findReceiverPeakIndex(values, 0, 10, -2)).toBe(1);
  });
});

describe("crossCorrelateDeltaUs", () => {
  // Uniform 2 µs grid with an asymmetric pulse so the shift is unambiguous.
  const dtUs = 2;
  const timeUs = Array.from({ length: 16 }, (_, i) => i * dtUs);
  const pulse = [0, 0, 0, 0, 0, 1, 0.5, -0.4, 0, 0, 0, 0, 0, 0, 0, 0];

  /** Shift an array right by `samples` positions (negative shifts left). */
  function shift(src: number[], samples: number): number[] {
    return src.map((_, i) => {
      const srcIdx = i - samples;
      return srcIdx >= 0 && srcIdx < src.length ? src[srcIdx] : 0;
    });
  }

  it("recovers positive and negative time shifts in µs", () => {
    // +3 samples later at 2 µs/sample => +6 µs.
    expect(
      crossCorrelateDeltaUs(timeUs, shift(pulse, 3), timeUs, pulse, 15, 20, 20, dtUs),
    ).toBe(6);
    // -2 samples earlier at 2 µs/sample => -4 µs.
    expect(
      crossCorrelateDeltaUs(timeUs, shift(pulse, -2), timeUs, pulse, 15, 20, 20, dtUs),
    ).toBe(-4);
  });

  it("is invariant to DC offset and positive amplitude scaling", () => {
    const shifted = shift(pulse, 2).map((v) => v * 7.5 + 12.3);
    const refScaled = pulse.map((v) => v * 0.2 - 3.1);
    expect(
      crossCorrelateDeltaUs(timeUs, shifted, timeUs, refScaled, 15, 20, 20, dtUs),
    ).toBe(4);
  });

  it("returns null for flat signals, too few samples, or invalid dtUs", () => {
    const flat = new Array<number>(timeUs.length).fill(5);
    expect(crossCorrelateDeltaUs(timeUs, flat, timeUs, pulse, 15, 20, 20, dtUs)).toBeNull();
    expect(crossCorrelateDeltaUs(timeUs, pulse, timeUs, flat, 15, 20, 20, dtUs)).toBeNull();
    // Window [15, 15] holds no samples (< 2).
    expect(crossCorrelateDeltaUs(timeUs, pulse, timeUs, pulse, 15, 0, 0, dtUs)).toBeNull();
    // Invalid dtUs values return null.
    expect(crossCorrelateDeltaUs(timeUs, pulse, timeUs, pulse, 15, 20, 20, 0)).toBeNull();
    expect(crossCorrelateDeltaUs(timeUs, pulse, timeUs, pulse, 15, 20, 20, -1)).toBeNull();
    expect(crossCorrelateDeltaUs(timeUs, pulse, timeUs, pulse, 15, 20, 20, Number.NaN)).toBeNull();
  });
});

describe("computeVelocityMps", () => {
  it("computes distanceMm * 1000 / (deltaTUs - systemDelayUs)", () => {
    // (100 mm * 1000) / (25 µs - 5 µs) = 5000 m/s.
    expect(computeVelocityMps(25, 100, 5)).toBe(5000);
    expect(computeVelocityMps(20, 100, 0)).toBe(5000);
  });

  it("returns null for zero or negative effective delta-T", () => {
    expect(computeVelocityMps(10, 100, 10)).toBeNull();
    expect(computeVelocityMps(10, 100, 15)).toBeNull();
  });

  it("returns null for non-positive distance or non-finite inputs", () => {
    expect(computeVelocityMps(20, 0, 0)).toBeNull();
    expect(computeVelocityMps(20, -50, 0)).toBeNull();
    expect(computeVelocityMps(Number.NaN, 100, 0)).toBeNull();
    expect(computeVelocityMps(20, Number.POSITIVE_INFINITY, 0)).toBeNull();
    expect(computeVelocityMps(20, 100, Number.NaN)).toBeNull();
  });
});

describe("pickerToAnalysisResult", () => {
  it("returns empty fields when canceled or incomplete", () => {
    const canceled: PickerState = {
      ...makeConfirmedState(10, 20, 30, 50),
      isCanceled: true,
    };
    const incomplete: PickerState = {
      ...makeConfirmedState(10, 20, 30, 50),
      receiverPeak: null,
    };
    for (const state of [canceled, incomplete]) {
      expect(pickerToAnalysisResult(state, "sample.csv")).toEqual({
        fileName: "sample.csv",
        triggerStartTimeUs: null,
        triggerPeakTimeUs: null,
        receiverStartTimeUs: null,
        receiverPeakTimeUs: null,
        stsDeltaTUs: null,
        ptpDeltaTUs: null,
        stsDeltaTCorrectedUs: null,
        ptpDeltaTCorrectedUs: null,
        stsVelocityMps: null,
        ptpVelocityMps: null,
        distanceMm: null,
      });
    }
  });

  it("computes delta-Ts and omits velocity fields when velocity is disabled", () => {
    const state = makeConfirmedState(10, 20, 35, 60);
    const result = pickerToAnalysisResult(state, "sample.csv", {
      enabled: false,
      distanceMm: 100,
      systemDelayUs: 5,
    });
    expect(result.stsDeltaTUs).toBe(25);
    expect(result.ptpDeltaTUs).toBe(40);
    expect(result.stsDeltaTCorrectedUs).toBeNull();
    expect(result.ptpDeltaTCorrectedUs).toBeNull();
    expect(result.stsVelocityMps).toBeNull();
    expect(result.ptpVelocityMps).toBeNull();
    expect(result.distanceMm).toBeNull();
  });

  it("computes corrected delta-Ts and velocities when velocity is enabled", () => {
    const state = makeConfirmedState(10, 20, 35, 60);
    const result = pickerToAnalysisResult(state, "sample.csv", {
      enabled: true,
      distanceMm: 100,
      systemDelayUs: 5,
    });
    expect(result.stsDeltaTUs).toBe(25);
    expect(result.ptpDeltaTUs).toBe(40);
    expect(result.stsDeltaTCorrectedUs).toBe(20);
    expect(result.ptpDeltaTCorrectedUs).toBe(35);
    // (100 * 1000) / 20 = 5000 m/s; (100 * 1000) / 35 ≈ 2857.14 m/s.
    expect(result.stsVelocityMps).toBe(5000);
    expect(result.ptpVelocityMps).toBeCloseTo(100000 / 35);
    expect(result.distanceMm).toBe(100);
  });
});

describe("isConfirmedResult", () => {
  it("returns true only when all four pick times are set", () => {
    const confirmed = pickerToAnalysisResult(
      makeConfirmedState(10, 20, 30, 50),
      "a.csv",
    );
    expect(isConfirmedResult(confirmed)).toBe(true);
    expect(isConfirmedResult({ ...confirmed, receiverPeakTimeUs: null })).toBe(false);
  });
});

describe("pickerStateFromResult", () => {
  const display: DisplayWaveform = {
    timeUs: [0, 10, 20, 30, 40],
    transmitterV: [0, 0.5, 1.0, 0.2, 0],
    receiverV: [0, 0.1, 0.3, 0.9, 0.4],
  };

  it("returns emptyPickerState when the display waveform is empty", () => {
    const result = pickerToAnalysisResult(
      makeConfirmedState(10, 20, 30, 40),
      "a.csv",
    );
    expect(
      pickerStateFromResult(result, { timeUs: [], transmitterV: [], receiverV: [] }),
    ).toEqual(emptyPickerState());
  });

  it("snaps in-range picks to the displayed grid and leaves trimmed-out picks null", () => {
    const result: AnalysisResult = {
      ...pickerToAnalysisResult(makeConfirmedState(10, 20, 30, 40), "a.csv"),
      // 9.4 snaps to 10; -5 is trimmed out before display start 0.
      triggerStartTimeUs: 9.4,
      triggerPeakTimeUs: -5,
      // 29.8 snaps to 30; 50 is trimmed out after display end 40.
      receiverStartTimeUs: 29.8,
      receiverPeakTimeUs: 50,
    };
    expect(pickerStateFromResult(result, display)).toEqual({
      triggerStart: { axis: "trigger", kind: "start", index: 1, timeUs: 10, voltage: 0.5 },
      triggerPeak: null,
      receiverStart: { axis: "receiver", kind: "start", index: 3, timeUs: 30, voltage: 0.9 },
      receiverPeak: null,
      isConfirmed: false,
      isCanceled: false,
    });
  });
});
