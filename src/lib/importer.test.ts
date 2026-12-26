import { describe, expect, it } from "vitest";
import type { ImportMappingMemo, ImportSpec } from "../types";
import {
  filterFilesByKeywords,
  guessImportSpec,
  IMPORT_ERRORS,
  matchesMemoHeader,
  matchesRememberedSpec,
  parseWithSpec,
  specsEqual,
  splitCells,
  STANDARD_CSV_SPEC,
} from "./importer";
import { RAW_WAVEFORM_ERRORS } from "./waveform";

/** Build a lightweight File instance from a name for keyword filter tests. */
function makeFile(name: string): File {
  return new File([""], name, { type: "text/csv" });
}

describe("guessImportSpec", () => {
  it("returns null for empty, narrow, or non-numeric inputs", () => {
    expect(guessImportSpec("")).toBeNull();
    expect(guessImportSpec("   \n\t\n  ")).toBeNull();
    // Only two columns: below the three-column minimum.
    expect(guessImportSpec("t,v\n0,1\n1,2\n")).toBeNull();
    // Three columns exist, but no row has three numeric leading cells.
    expect(guessImportSpec("a,b,c\none,two,three\nfour,five,six\n")).toBeNull();
  });

  it("detects CSV, TSV, semicolon, and whitespace delimiters", () => {
    const csv = guessImportSpec("Time,CH1,CH2\n0,1,2\n1,3,4\n");
    expect(csv?.spec.delimiter).toBe(",");
    expect(csv?.spec.skipLines).toBe(1);
    expect(csv?.columns).toEqual(["Time", "CH1", "CH2"]);

    const tsv = guessImportSpec("Time\tCH1\tCH2\n0\t1\t2\n1\t3\t4\n");
    expect(tsv?.spec.delimiter).toBe("\t");
    expect(tsv?.spec.skipLines).toBe(1);
    expect(tsv?.columns).toEqual(["Time", "CH1", "CH2"]);

    const semi = guessImportSpec("Time;CH1;CH2\n0;1;2\n1;3;4\n");
    expect(semi?.spec.delimiter).toBe(";");
    expect(semi?.spec.skipLines).toBe(1);
    expect(semi?.columns).toEqual(["Time", "CH1", "CH2"]);

    const ws = guessImportSpec(
      "Time [ms]   Transmitter [mV]   Receiver [V]\n" +
        "  0.0   1.0   2.0\n" +
        "  1.0   3.0   4.0\n",
    );
    expect(ws?.spec.delimiter).toBe("whitespace");
    expect(ws?.spec.skipLines).toBe(1);
    // Whitespace tables skip header-name role inference and stay positional.
    expect(ws?.spec.timeColumn).toBe(0);
    expect(ws?.spec.transmitterColumn).toBe(1);
    expect(ws?.spec.receiverColumn).toBe(2);
  });

  it("strips a leading UTF-8 BOM before sniffing header and data", () => {
    const withHeader = guessImportSpec("\uFEFFTime,Tx,Rx\n0,1,2\n1,3,4\n");
    expect(withHeader?.columns).toEqual(["Time", "Tx", "Rx"]);
    expect(withHeader?.spec.skipLines).toBe(1);

    // Without BOM stripping, cell 0 on a headerless file fails looksNumeric.
    const headerless = guessImportSpec("\uFEFF0,1,2\n1,3,4\n");
    expect(headerless?.columns).toBeNull();
    expect(headerless?.spec.skipLines).toBe(0);
  });

  it("skips metadata blocks and unwraps key-prefixed quoted headers", () => {
    const text = [
      '"MODEL","SCOPE-1"',
      '"HORIZ_UNITS","ms"',
      '"VERT_UNITS","mV","V"',
      '"DATA"',
      '"SIGNAL","Time","CH2","CH1"',
      "0.0,1.0,2.0",
      "0.1,1.5,2.5",
    ].join("\n");

    const detected = guessImportSpec(text);
    expect(detected).not.toBeNull();
    // 4-cell header against median width 3 drops the leading "SIGNAL" key.
    expect(detected?.columns).toEqual(["Time", "CH2", "CH1"]);
    expect(detected?.spec.skipLines).toBe(5);
    // Reordered CH2 / CH1 headers map receiver to column 1 and transmitter to 2.
    expect(detected?.spec.timeColumn).toBe(0);
    expect(detected?.spec.transmitterColumn).toBe(2);
    expect(detected?.spec.receiverColumn).toBe(1);
    expect(detected?.spec.timeUnit).toBe("ms");
    expect(detected?.spec.transmitterVoltageUnit).toBe("mV");
    expect(detected?.spec.receiverVoltageUnit).toBe("V");
  });

  it("infers time and voltage units from headers and metadata lines", () => {
    const fromHeader = guessImportSpec(
      "Time [ns],Transmitter [mV],Receiver [V]\n0,10,0.5\n1,20,0.6\n",
    );
    expect(fromHeader?.spec.timeUnit).toBe("ns");
    expect(fromHeader?.spec.transmitterVoltageUnit).toBe("mV");
    expect(fromHeader?.spec.receiverVoltageUnit).toBe("V");

    const microHeader = guessImportSpec(
      "Time [µs],CH1 [V],CH2 [mV]\n0,1,2\n1,3,4\n",
    );
    expect(microHeader?.spec.timeUnit).toBe("us");
    expect(microHeader?.spec.transmitterVoltageUnit).toBe("V");
    expect(microHeader?.spec.receiverVoltageUnit).toBe("mV");

    // A single voltage unit token in metadata fills both channel slots.
    const singleMeta = guessImportSpec(
      [
        "Time Units,us",
        "Vertical Unit,mV",
        "t,ch1,ch2",
        "0,1,2",
        "1,3,4",
      ].join("\n"),
    );
    expect(singleMeta?.spec.timeUnit).toBe("us");
    expect(singleMeta?.spec.transmitterVoltageUnit).toBe("mV");
    expect(singleMeta?.spec.receiverVoltageUnit).toBe("mV");

    // Header units take precedence over conflicting metadata lines.
    const headerWins = guessImportSpec(
      [
        "Axis Unit,ms",
        "Scale Unit,mV",
        "Time [s],Transmitter [V],Receiver [mV]",
        "0,1,2",
        "1,3,4",
      ].join("\n"),
    );
    expect(headerWins?.spec.timeUnit).toBe("ms");
    expect(headerWins?.spec.transmitterVoltageUnit).toBe("V");
    expect(headerWins?.spec.receiverVoltageUnit).toBe("mV");
  });

  it("defaults time to s and voltages to V when no unit hints exist", () => {
    const detected = guessImportSpec("0,1,2\n1,3,4\n");
    expect(detected?.columns).toBeNull();
    expect(detected?.spec).toEqual({
      delimiter: ",",
      skipLines: 0,
      timeColumn: 0,
      transmitterColumn: 1,
      receiverColumn: 2,
      timeUnit: "s",
      transmitterVoltageUnit: "V",
      receiverVoltageUnit: "V",
    });
  });

  it("strips trailing empty header cells left by a trailing delimiter", () => {
    const detected = guessImportSpec("Time,CH1,CH2,\n0,1,2,\n1,3,4,\n");
    expect(detected?.columns).toEqual(["Time", "CH1", "CH2"]);
    expect(detected?.spec.skipLines).toBe(1);
  });
});

describe("parseWithSpec", () => {
  it("normalizes time units to us and voltage units to V independently", () => {
    const cases: Array<{
      timeUnit: ImportSpec["timeUnit"];
      inputTime: number;
      expectedUs: number;
    }> = [
      { timeUnit: "s", inputTime: 0.002, expectedUs: 2000 }, // 0.002 s * 1e6 = 2000 µs
      { timeUnit: "ms", inputTime: 2, expectedUs: 2000 }, // 2 ms * 1e3 = 2000 µs
      { timeUnit: "us", inputTime: 2, expectedUs: 2 },
      { timeUnit: "ns", inputTime: 2000, expectedUs: 2 }, // 2000 ns * 1e-3 = 2 µs
    ];

    for (const c of cases) {
      const spec: ImportSpec = {
        ...STANDARD_CSV_SPEC,
        timeUnit: c.timeUnit,
        transmitterVoltageUnit: "mV",
        receiverVoltageUnit: "V",
      };
      const raw = parseWithSpec(
        `h1,h2,h3\n0,500,1.5\n${c.inputTime},-250,2.5\n`,
        "sample.csv",
        spec,
      );
      expect(raw.fileName).toBe("sample.csv");
      expect(raw.timeUs).toEqual([0, c.expectedUs]);
      expect(raw.transmitterVRaw).toEqual([0.5, -0.25]);
      expect(raw.receiverVRaw).toEqual([1.5, 2.5]);
    }
  });

  it("strips UTF-8 BOM, handles CRLF/CR endings, and tolerates blank lines", () => {
    const text = "\uFEFFh1,h2,h3\r\n\r\n0,1,2\r\n\n0.001,3,4\r0.002,5,6\r\n";
    const raw = parseWithSpec(text, "crlf.csv", STANDARD_CSV_SPEC);
    expect(raw.timeUs).toEqual([0, 1000, 2000]);
    expect(raw.transmitterVRaw).toEqual([1, 3, 5]);
    expect(raw.receiverVRaw).toEqual([2, 4, 6]);
  });

  it("rejects short rows with 1-based row number and required column count", () => {
    const text = "h1,h2,h3\n0,1,2\n1,3\n";
    expect(() =>
      parseWithSpec(text, "short.csv", STANDARD_CSV_SPEC),
    ).toThrow(/Row 3: found 2 cell\(s\).*column 3/);
  });

  it("rejects empty mapped cells instead of coercing them to zero", () => {
    const text = "h1,h2,h3\n0,,2\n1,3,4\n";
    expect(() =>
      parseWithSpec(text, "empty-cell.csv", STANDARD_CSV_SPEC),
    ).toThrow("Row 2: a mapped column is empty.");
  });

  it("rejects non-finite numeric values", () => {
    for (const bad of ["NaN", "Infinity", "-Infinity", "abc"]) {
      const text = `h1,h2,h3\n0,1,2\n1,${bad},4\n`;
      expect(() =>
        parseWithSpec(text, "bad.csv", STANDARD_CSV_SPEC),
      ).toThrow(/Row 3: mapped columns are not finite numbers/);
    }
  });

  it("throws IMPORT_ERRORS.empty when no data rows remain after skipLines", () => {
    expect(() =>
      parseWithSpec("h1,h2,h3\n\n   \n", "empty.csv", STANDARD_CSV_SPEC),
    ).toThrow(IMPORT_ERRORS.empty);
  });

  it("throws RAW_WAVEFORM_ERRORS for fewer than two points or non-monotonic time", () => {
    expect(() =>
      parseWithSpec("h1,h2,h3\n0,1,2\n", "one.csv", STANDARD_CSV_SPEC),
    ).toThrow(RAW_WAVEFORM_ERRORS.few);

    // Equal timestamps fail strict monotonicity.
    expect(() =>
      parseWithSpec("h1,h2,h3\n1,1,2\n1,3,4\n", "dup.csv", STANDARD_CSV_SPEC),
    ).toThrow(RAW_WAVEFORM_ERRORS.monotonic);

    // Decreasing timestamps fail strict monotonicity.
    expect(() =>
      parseWithSpec("h1,h2,h3\n2,1,2\n1,3,4\n", "dec.csv", STANDARD_CSV_SPEC),
    ).toThrow(RAW_WAVEFORM_ERRORS.monotonic);
  });
});

describe("matchesRememberedSpec", () => {
  it("accepts matching finite rows and strips BOM and blank lines", () => {
    const text = "\uFEFFh1,h2,h3\n\n0,1,2\n\n1,3,4\n";
    expect(matchesRememberedSpec(text, STANDARD_CSV_SPEC)).toBe(true);
  });

  it("returns false for empty data, short rows, or non-finite values", () => {
    expect(matchesRememberedSpec("h1,h2,h3\n\n", STANDARD_CSV_SPEC)).toBe(false);
    expect(matchesRememberedSpec("h1,h2,h3\n0,1\n", STANDARD_CSV_SPEC)).toBe(
      false,
    );
    expect(
      matchesRememberedSpec("h1,h2,h3\n0,NaN,2\n", STANDARD_CSV_SPEC),
    ).toBe(false);
    expect(
      matchesRememberedSpec("h1,h2,h3\n0,abc,2\n", STANDARD_CSV_SPEC),
    ).toBe(false);
  });

  it("samples at most 50 non-blank data rows", () => {
    const rows = Array.from({ length: 50 }, (_, i) => `${i},1,2`);
    // Row 51 is invalid, but lies outside the 50-row fingerprint window.
    const text = ["h1,h2,h3", ...rows, "bad,data,row"].join("\n");
    expect(matchesRememberedSpec(text, STANDARD_CSV_SPEC)).toBe(true);
  });
});

describe("specsEqual", () => {
  it("returns true for identical specs and false when any field differs", () => {
    expect(specsEqual(STANDARD_CSV_SPEC, { ...STANDARD_CSV_SPEC })).toBe(true);

    const mutations: Array<Partial<ImportSpec>> = [
      { delimiter: "\t" },
      { skipLines: 2 },
      { timeColumn: 1 },
      { transmitterColumn: 2 },
      { receiverColumn: 0 },
      { timeUnit: "ms" },
      { transmitterVoltageUnit: "mV" },
      { receiverVoltageUnit: "mV" },
    ];
    for (const patch of mutations) {
      expect(
        specsEqual(STANDARD_CSV_SPEC, { ...STANDARD_CSV_SPEC, ...patch }),
      ).toBe(false);
    }
  });
});

describe("matchesMemoHeader", () => {
  const baseMemo: ImportMappingMemo = {
    spec: STANDARD_CSV_SPEC,
    headerCells: ["Time", "CH1", "CH2"],
  };

  it("matches only when delimiter and header cells match in exact order", () => {
    expect(
      matchesMemoHeader(
        { spec: STANDARD_CSV_SPEC, columns: ["Time", "CH1", "CH2"] },
        baseMemo,
      ),
    ).toBe(true);

    // Null headers on either side never match by header.
    expect(
      matchesMemoHeader({ spec: STANDARD_CSV_SPEC, columns: null }, baseMemo),
    ).toBe(false);
    expect(
      matchesMemoHeader(
        { spec: STANDARD_CSV_SPEC, columns: ["Time", "CH1", "CH2"] },
        { ...baseMemo, headerCells: null },
      ),
    ).toBe(false);

    // Delimiter mismatch fails even when column names match.
    expect(
      matchesMemoHeader(
        {
          spec: { ...STANDARD_CSV_SPEC, delimiter: "\t" },
          columns: ["Time", "CH1", "CH2"],
        },
        baseMemo,
      ),
    ).toBe(false);

    // Different order or length fails.
    expect(
      matchesMemoHeader(
        { spec: STANDARD_CSV_SPEC, columns: ["Time", "CH2", "CH1"] },
        baseMemo,
      ),
    ).toBe(false);
    expect(
      matchesMemoHeader(
        { spec: STANDARD_CSV_SPEC, columns: ["Time", "CH1"] },
        baseMemo,
      ),
    ).toBe(false);
  });
});

describe("splitCells", () => {
  it("splits delimited lines, trims cells, and preserves empty cells", () => {
    expect(splitCells(" a , , c ", ",")).toEqual(["a", "", "c"]);
    expect(splitCells(" a ; b ; ", ";")).toEqual(["a", "b", ""]);
    expect(splitCells("a\t  b \tc", "\t")).toEqual(["a", "b", "c"]);
  });

  it("collapses runs of whitespace in whitespace mode", () => {
    expect(splitCells("  1.0   \t 2.0   3.0  ", "whitespace")).toEqual([
      "1.0",
      "2.0",
      "3.0",
    ]);
  });
});

describe("filterFilesByKeywords", () => {
  const files = [
    makeFile("SpecimenA_Dry_01.csv"),
    makeFile("SpecimenA_Wet_02.csv"),
    makeFile("SpecimenB_Dry_03.csv"),
  ];

  it("returns input unchanged when keywords are empty or blank", () => {
    expect(filterFilesByKeywords(files, "", "AND")).toBe(files);
    expect(filterFilesByKeywords(files, "  , ,  ", "OR")).toBe(files);
  });

  it("applies case-insensitive AND matching", () => {
    const matched = filterFilesByKeywords(files, " specimenA , DRY ", "AND");
    expect(matched.map((f) => f.name)).toEqual(["SpecimenA_Dry_01.csv"]);
  });

  it("applies case-insensitive OR matching and ignores empty entries", () => {
    const matched = filterFilesByKeywords(files, "wet, , specimenb,", "OR");
    expect(matched.map((f) => f.name)).toEqual([
      "SpecimenA_Wet_02.csv",
      "SpecimenB_Dry_03.csv",
    ]);
  });
});
