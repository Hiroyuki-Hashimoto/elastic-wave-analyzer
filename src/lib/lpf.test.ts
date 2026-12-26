import { describe, expect, it } from "vitest";
import {
  LPF_ORDER,
  applyReceiverLpf,
  designButterLowpassSos,
  estimateSamplingRateHz,
  validateLpf,
} from "./lpf";

/** Build a sampled sine wave over n samples at sampling rate fsHz. */
function makeSine(n: number, freqHz: number, fsHz: number): number[] {
  return Array.from({ length: n }, (_, i) =>
    // phase = 2*pi*f*t where t = i / fsHz.
    Math.sin((2 * Math.PI * freqHz * i) / fsHz),
  );
}

/** Return the index of the maximum value inside [start, end). */
function argMax(values: number[], start: number, end: number): number {
  let bestIdx = start;
  for (let i = start + 1; i < end; i++) {
    // Track the first peak encountered in the window.
    if (values[i] > values[bestIdx]) bestIdx = i;
  }
  return bestIdx;
}

/** Compute root-mean-square amplitude over [start, end). */
function rms(values: number[], start: number, end: number): number {
  let sumSq = 0;
  for (let i = start; i < end; i++) {
    sumSq += values[i] * values[i];
  }
  return Math.sqrt(sumSq / (end - start));
}

describe("estimateSamplingRateHz", () => {
  it("computes the sampling rate for a uniform microsecond grid", () => {
    // 10 us spacing -> 1e6 / 10 = 100 kHz.
    const fs = estimateSamplingRateHz([0, 10, 20, 30, 40]);
    expect(fs).toBeCloseTo(100_000, 6);
  });

  it("uses the mean spacing for a non-uniform grid", () => {
    // Mean dt = (5 + 15 + 10) / 3 = 10 us -> 100 kHz.
    const fs = estimateSamplingRateHz([0, 5, 20, 30]);
    expect(fs).toBeCloseTo(100_000, 6);
  });

  it("returns null for fewer than two samples", () => {
    expect(estimateSamplingRateHz([])).toBeNull();
    expect(estimateSamplingRateHz([0])).toBeNull();
  });

  it("returns null for zero or negative spacing", () => {
    expect(estimateSamplingRateHz([0, 10, 10, 20])).toBeNull();
    expect(estimateSamplingRateHz([0, 10, 5, 20])).toBeNull();
  });

  it("returns null for non-finite time values", () => {
    expect(estimateSamplingRateHz([0, Number.NaN, 20])).toBeNull();
    expect(estimateSamplingRateHz([0, Number.POSITIVE_INFINITY])).toBeNull();
    expect(estimateSamplingRateHz([Number.NEGATIVE_INFINITY, 10])).toBeNull();
  });
});

describe("validateLpf", () => {
  it("returns null when cutoff is zero, negative, or non-finite", () => {
    expect(validateLpf(0, 100_000)).toBeNull();
    expect(validateLpf(-5, 100_000)).toBeNull();
    expect(validateLpf(Number.NaN, 100_000)).toBeNull();
    expect(validateLpf(Number.POSITIVE_INFINITY, 100_000)).toBeNull();
  });

  it("returns null when fsHz is null or non-finite", () => {
    expect(validateLpf(10, null)).toBeNull();
    expect(validateLpf(10, Number.NaN)).toBeNull();
    expect(validateLpf(10, Number.POSITIVE_INFINITY)).toBeNull();
  });

  it("returns null when cutoff is strictly below Nyquist", () => {
    // Nyquist is 50 kHz at fs = 100 kHz.
    expect(validateLpf(49.9, 100_000)).toBeNull();
  });

  it("returns a warning string when cutoff is at or above Nyquist", () => {
    const atNyquist = validateLpf(50, 100_000);
    expect(atNyquist).toMatch(/LPF skipped: cutoff 50 kHz/);
    expect(atNyquist).toMatch(/50\.000 kHz/);

    const aboveNyquist = validateLpf(75, 100_000);
    expect(aboveNyquist).toMatch(/LPF skipped: cutoff 75 kHz/);
    expect(aboveNyquist).toMatch(/50\.000 kHz/);
  });
});

describe("designButterLowpassSos", () => {
  it("produces unit DC gain on every biquad section", () => {
    const sections = designButterLowpassSos(10_000, 100_000, LPF_ORDER);
    for (const s of sections) {
      // H(z=1) = (b0 + b1 + b2) / (1 + a1 + a2) == 1.
      const dcGain = (s.b0 + s.b1 + s.b2) / (1 + s.a1 + s.a2);
      expect(dcGain).toBeCloseTo(1, 12);
    }
  });

  it("returns ceil(order / 2) sections for even and odd orders", () => {
    expect(designButterLowpassSos(10_000, 100_000, 2)).toHaveLength(1);
    expect(designButterLowpassSos(10_000, 100_000, 4)).toHaveLength(2);
    expect(designButterLowpassSos(10_000, 100_000, 3)).toHaveLength(2);
    const oddSections = designButterLowpassSos(10_000, 100_000, 5);
    expect(oddSections).toHaveLength(3);

    // The trailing real-pole section has zero z^-2 coefficients.
    const last = oddSections[oddSections.length - 1];
    expect(last.b2).toBe(0);
    expect(last.a2).toBe(0);
    const lastDcGain = (last.b0 + last.b1 + last.b2) / (1 + last.a1 + last.a2);
    expect(lastDcGain).toBeCloseTo(1, 12);
  });
});

describe("applyReceiverLpf", () => {
  it("leaves a constant signal unchanged including edges", () => {
    const input = new Array<number>(64).fill(3.25);
    const out = applyReceiverLpf(input, 10, 100_000);
    expect(out).not.toBe(input);
    for (const sample of out) {
      expect(sample).toBeCloseTo(3.25, 10);
    }
  });

  it("preserves a passband sine with zero phase shift", () => {
    const fsHz = 100_000;
    const n = 200;
    // 2.5 kHz (period 40 samples) is well below the 20 kHz cutoff and
    // puts the sine peak cleanly on integer sample indices (40k + 10).
    const input = makeSine(n, 2_500, fsHz);
    const out = applyReceiverLpf(input, 20, fsHz);

    // Compare one interior period [70, 110) centered on the peak at 90.
    const inPeak = argMax(input, 70, 110);
    const outPeak = argMax(out, 70, 110);
    expect(outPeak).toBe(inPeak);
    expect(out[outPeak]).toBeCloseTo(input[inPeak], 3);
  });

  it("heavily attenuates a stopband high-frequency sine", () => {
    const fsHz = 100_000;
    const n = 200;
    // 40 kHz is 4x the 10 kHz cutoff; filtfilt yields |H|^2 attenuation.
    const input = makeSine(n, 40_000, fsHz);
    const out = applyReceiverLpf(input, 10, fsHz);

    const inRms = rms(input, 50, 150);
    const outRms = rms(out, 50, 150);
    expect(outRms / inRms).toBeLessThan(0.01);
  });

  it("returns a new copy when bypassed by invalid settings or short input", () => {
    const signal = [1, 2, 3, 4];

    const zeroCutoff = applyReceiverLpf(signal, 0, 100_000);
    expect(zeroCutoff).toEqual(signal);
    expect(zeroCutoff).not.toBe(signal);

    const negCutoff = applyReceiverLpf(signal, -10, 100_000);
    expect(negCutoff).toEqual(signal);
    expect(negCutoff).not.toBe(signal);

    const atNyquist = applyReceiverLpf(signal, 50, 100_000);
    expect(atNyquist).toEqual(signal);
    expect(atNyquist).not.toBe(signal);

    const aboveNyquist = applyReceiverLpf(signal, 80, 100_000);
    expect(aboveNyquist).toEqual(signal);
    expect(aboveNyquist).not.toBe(signal);

    const nullFs = applyReceiverLpf(signal, 10, null);
    expect(nullFs).toEqual(signal);
    expect(nullFs).not.toBe(signal);

    const singleSample = [42];
    const shortOut = applyReceiverLpf(singleSample, 10, 100_000);
    expect(shortOut).toEqual(singleSample);
    expect(shortOut).not.toBe(singleSample);
  });
});
