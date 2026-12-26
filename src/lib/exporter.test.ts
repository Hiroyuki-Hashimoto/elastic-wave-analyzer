import { describe, expect, it } from "vitest";
import type { AnalysisResult } from "../types";
import {
  DISTANCE_DECIMALS,
  RESULTS_CSV_HEADER,
  TIME_DECIMALS,
  VELOCITY_DECIMALS,
  exportResultsCsv,
  formatAnalysisResultCells,
  formatNumberCell,
  makeTimestampedFileName,
} from "./exporter";

// Builds a synthetic confirmed result with overrides for boundary cases.
function makeResult(overrides: Partial<AnalysisResult> = {}): AnalysisResult {
  return {
    fileName: "sample.csv",
    triggerStartTimeUs: 10.04,
    triggerPeakTimeUs: 15.26,
    receiverStartTimeUs: 50.15,
    receiverPeakTimeUs: 60.8,
    stsDeltaTUs: 40.11,
    ptpDeltaTUs: 45.54,
    stsDeltaTCorrectedUs: 38.11,
    ptpDeltaTCorrectedUs: 43.54,
    stsVelocityMps: 2623.9834,
    ptpVelocityMps: 2296.7386,
    distanceMm: 100.0,
    ...overrides,
  };
}

describe("RESULTS_CSV_HEADER", () => {
  it("matches the exact 12 columns and order", () => {
    expect(RESULTS_CSV_HEADER).toEqual([
      "File_Name",
      "Trig_Start(us)",
      "Trig_Peak(us)",
      "Rec_Start(us)",
      "Rec_Peak(us)",
      "deltaT_STS(us)",
      "deltaT_PTP(us)",
      "deltaT_STS_corrected(us)",
      "deltaT_PTP_corrected(us)",
      "velocity_STS(m/s)",
      "velocity_PTP(m/s)",
      "Distance(mm)",
    ]);
    expect(RESULTS_CSV_HEADER).toHaveLength(12);
  });
});

describe("formatNumberCell", () => {
  it("returns an empty string for missing or non-finite values", () => {
    expect(formatNumberCell(null, 1)).toBe("");
    expect(formatNumberCell(undefined, 3)).toBe("");
    expect(formatNumberCell(Number.NaN, 1)).toBe("");
    expect(formatNumberCell(Number.POSITIVE_INFINITY, 1)).toBe("");
    expect(formatNumberCell(Number.NEGATIVE_INFINITY, 3)).toBe("");
  });

  it("formats finite numbers with rounding and negative signs", () => {
    expect(formatNumberCell(0, TIME_DECIMALS)).toBe("0.0");
    expect(formatNumberCell(12.34, TIME_DECIMALS)).toBe("12.3");
    expect(formatNumberCell(12.36, TIME_DECIMALS)).toBe("12.4");
    expect(formatNumberCell(-5.67, TIME_DECIMALS)).toBe("-5.7");
    expect(formatNumberCell(2623.9834, VELOCITY_DECIMALS)).toBe("2623.983");
    expect(formatNumberCell(-0.1236, DISTANCE_DECIMALS)).toBe("-0.124");
  });
});

describe("formatAnalysisResultCells", () => {
  it("emits 12 empty strings for a null (unprocessed) result", () => {
    const cells = formatAnalysisResultCells(null);
    expect(cells).toHaveLength(12);
    expect(cells).toEqual(Array(12).fill(""));
  });

  it("formats a confirmed result with 1 decimal for times and 3 for velocity/distance", () => {
    const cells = formatAnalysisResultCells(makeResult());
    expect(cells).toEqual([
      "sample.csv",
      "10.0",
      "15.3",
      "50.1",
      "60.8",
      "40.1",
      "45.5",
      "38.1",
      "43.5",
      "2623.983",
      "2296.739",
      "100.000",
    ]);
  });

  it("renders null numeric fields as empty cells while keeping other columns aligned", () => {
    const cells = formatAnalysisResultCells(
      makeResult({
        stsDeltaTCorrectedUs: null,
        ptpDeltaTCorrectedUs: null,
        stsVelocityMps: null,
        ptpVelocityMps: null,
        distanceMm: null,
      }),
    );
    expect(cells.slice(7)).toEqual(["", "", "", "", ""]);
    expect(cells).toHaveLength(12);
  });
});

describe("exportResultsCsv", () => {
  it("writes only the header line with a trailing newline for empty input", () => {
    expect(exportResultsCsv([])).toBe(`${RESULTS_CSV_HEADER.join(",")}\n`);
  });

  it("serializes header, rows, and a trailing newline", () => {
    const csv = exportResultsCsv([
      makeResult({ fileName: "a.csv" }),
      makeResult({ fileName: "b.csv", distanceMm: 50.5 }),
    ]);
    const lines = csv.split("\n");
    // Expect header, two data rows, and an empty element after the trailing LF.
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe(RESULTS_CSV_HEADER.join(","));
    expect(lines[1]).toBe(
      "a.csv,10.0,15.3,50.1,60.8,40.1,45.5,38.1,43.5,2623.983,2296.739,100.000",
    );
    expect(lines[2]).toBe(
      "b.csv,10.0,15.3,50.1,60.8,40.1,45.5,38.1,43.5,2623.983,2296.739,50.500",
    );
    expect(lines[3]).toBe("");
  });

  it("escapes file names containing commas, quotes, CR, or LF per RFC 4180", () => {
    const csv = exportResultsCsv([
      makeResult({ fileName: "wave,1.csv" }),
      makeResult({ fileName: 'wave"1".csv' }),
      makeResult({ fileName: "wave\r\n1.csv" }),
      makeResult({ fileName: "wave\n1.csv" }),
      makeResult({ fileName: "" }),
    ]);
    const expectedTail = "10.0,15.3,50.1,60.8,40.1,45.5,38.1,43.5,2623.983,2296.739,100.000";
    expect(csv).toBe(
      [
        RESULTS_CSV_HEADER.join(","),
        `"wave,1.csv",${expectedTail}`,
        `"wave""1"".csv",${expectedTail}`,
        `"wave\r\n1.csv",${expectedTail}`,
        `"wave\n1.csv",${expectedTail}`,
        `,${expectedTail}`,
      ].join("\n") + "\n",
    );
  });
});

describe("makeTimestampedFileName", () => {
  it("zero-pads local date and time components deterministically", () => {
    // Month is 0-indexed, so 0 represents January (2026-01-05 09:04:03).
    const fixed = new Date(2026, 0, 5, 9, 4, 3);
    expect(makeTimestampedFileName("analysis_results", "csv", fixed)).toBe(
      "analysis_results_2026-01-05_09-04-03.csv",
    );
  });
});
