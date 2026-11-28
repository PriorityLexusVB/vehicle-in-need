import * as fs from "fs";
import * as path from "path";
import {
  checkOcrAllocation,
  normalizeOcrToken,
  ocrPdfWithVision,
  OcrWord,
  rebuildAllocationText,
} from "../allocationOcr";
import { parseAllocationSource } from "../allocationParser";

// Fixtures: Cloud Vision word boxes for the real Allocation 111 and 112 PDFs (Nov 2026), which
// were made with "Print to PDF" and have no text inside. Only words and positions are kept.
const fixture = (name: string) => path.join(__dirname, "fixtures", name);
const loadPages = (n: string): OcrWord[][] =>
  JSON.parse(fs.readFileSync(fixture(`allocation-${n}-ocr-words.json`), "utf8"));

const quiet = <T>(fn: () => T): T => {
  const log = console.log, warn = console.warn;
  console.log = () => {};
  console.warn = () => {};
  try { return fn(); } finally { console.log = log; console.warn = warn; }
};

describe("OCR of text-less allocation PDFs", () => {
  it("reads Allocation 112 exactly like the hand-checked transcription (31 cars, every field)", () => {
    const rebuilt = rebuildAllocationText(loadPages("112"));
    const parsed = quiet(() => parseAllocationSource(rebuilt.text));
    const verified = quiet(() => parseAllocationSource(fs.readFileSync(fixture("allocation-112-verified.txt"), "utf8")));

    expect(verified.vehicles).toHaveLength(31);
    expect(parsed.reportDate).toBe("2026-11-18");
    expect(parsed.vehicles).toEqual(verified.vehicles);
    expect(checkOcrAllocation(rebuilt, parsed)).toEqual([]);
  });

  it("reads all 50 rows of Allocation 111, including rows where OCR missed small marks", () => {
    const rebuilt = rebuildAllocationText(loadPages("111"));
    const parsed = quiet(() => parseAllocationSource(rebuilt.text));

    expect(rebuilt.allocationNumber).toBe("111");
    expect(rebuilt.rows.map((r) => r.rowNo)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    expect(parsed.reportDate).toBe("2026-11-05");
    expect(parsed.vehicles).toHaveLength(50);
    expect(checkOcrAllocation(rebuilt, parsed)).toEqual([]);

    // Values read off the PDF page image.
    const row17 = parsed.vehicles[16]; // OCR missed the "4" check digit on this row
    expect(row17).toMatchObject({ sourceCode: "9411A", color: "8X5 NIGHTFALL MICA", bos: "Y", arrival: "2026-12-15" });
    const row18 = parsed.vehicles[17]; // OCR returned a look-alike letter for the "Z" in PI
    expect(row18).toMatchObject({ sourceCode: "9441A", code: "RX450H+", color: "8X5 NIGHTFALL MICA", bos: "Y" });
    const row41 = parsed.vehicles[40]; // PI is "E" on this row
    expect(row41).toMatchObject({ sourceCode: "9706A", color: "M09 NORI GREEN PEARL W/ BLACK ROOF", bos: "N", arrival: "2026-11-14" });
  });

  it("keeps a report off the board when a row is lost", () => {
    const pages = loadPages("112");
    const dropped = pages.map((page) => page.filter((w) => w.t !== "VS51B935" && !(w.t === "9355A" && w.y0 > 0.36 && w.y0 < 0.4)));
    const rebuilt = rebuildAllocationText(dropped);
    const parsed = quiet(() => parseAllocationSource(rebuilt.text));
    expect(checkOcrAllocation(rebuilt, parsed)).not.toEqual([]);
  });

  it("refuses pages that are not an allocation table", () => {
    const rebuilt = rebuildAllocationText([[{ t: "Hello", x: 0.1, x1: 0.2, y0: 0.1, y1: 0.12 }]]);
    const parsed = quiet(() => parseAllocationSource(rebuilt.text));
    const problems = checkOcrAllocation(rebuilt, parsed);
    expect(problems).toContain("No allocation table found on any page");
    expect(problems).toContain("No car rows found");
  });

  // Each case below must keep the report off the board.
  const problemsFor = (pages: OcrWord[][]) => {
    const rebuilt = rebuildAllocationText(pages);
    const parsed = quiet(() => parseAllocationSource(rebuilt.text));
    return checkOcrAllocation(rebuilt, parsed, new Date("2026-11-28T12:00:00Z"));
  };
  const edit = (pages: OcrWord[][], fn: (w: OcrWord) => OcrWord | null) =>
    pages.map((page) => page.map(fn).filter((w): w is OcrWord => w !== null));

  it("refuses a page that came back blank", () => {
    const pages = loadPages("112");
    expect(problemsFor([pages[0], []])).toContain("Page 2 has no allocation table");
  });

  it("refuses a row whose BOS letter was not read, instead of treating it as N", () => {
    const pages = loadPages("112");
    const seq = pages[0].find((w) => w.t === "01641")!; // row 6, BOS "Y"
    const noBos = edit(pages, (w) => (w.t === "Y" && Math.abs(w.y0 - seq.y0) < 0.005 && w.x > seq.x1 ? null : w));
    expect(problemsFor(noBos)).toContain("Row 6: BOS (Y/N) not read");
  });

  it("refuses a value the OCR was not sure of", () => {
    const unsure = edit(loadPages("112"), (w) => (w.t === "08X5-41" ? { ...w, c: 0.5 } : w));
    expect(problemsFor(unsure).join(" ")).toMatch(/Row 7: OCR not sure of a key value/);
  });

  it("refuses two rows that ran together because a model number was misread", () => {
    const merged = edit(loadPages("112"), (w) => (w.t === "9904A" ? { ...w, t: "99O4A" } : w));
    expect(problemsFor(merged).join(" ")).toMatch(/Row 30: looks merged with another row/);
  });

  it("refuses a paint code that names two different colors", () => {
    // IRIDIUM (1L2) appears on several rows; misread just the first one.
    let seen = 0;
    const misread = edit(loadPages("112"), (w) => (w.t === "IRIDIUM" && seen++ === 0 ? { ...w, t: "IRIDLUM" } : w));
    expect(problemsFor(misread).join(" ")).toMatch(/Paint 1L2 is .* on one row and .* on another/);
  });

  it("refuses an unsure word in the model description, which decides model and grade", () => {
    const unsure = edit(loadPages("112"), (w) => (w.t === "TX" ? { ...w, c: 0.4 } : w));
    expect(problemsFor(unsure).join(" ")).toMatch(/Row 6: OCR not sure of a key value/);
  });

  it("treats a word with no confidence score as unsure", () => {
    const noScores = edit(loadPages("112"), (w) => ({ t: w.t, x: w.x, x1: w.x1, y0: w.y0, y1: w.y1 }));
    const problems = problemsFor(noScores).join(" ");
    expect(problems).toMatch(/OCR not sure of a key value/);
    expect(problems).toMatch(/OCR not sure of the report date or allocation number/);
  });

  it("refuses an unsure report date in the page heading", () => {
    const unsure = edit(loadPages("112"), (w) => (w.t === "11/18/2026" ? { ...w, c: 0.5 } : w));
    expect(problemsFor(unsure).join(" ")).toMatch(/Page 1: OCR not sure of the report date or allocation number/);
  });

  it("refuses one model number that reads as two different models", () => {
    // Rows 9-12 are all 9401A "RX 350 5-DOOR SUV 4X2"; misread the first one as an RX 500h.
    const pages = loadPages("112");
    const row9 = pages[0].find((w) => w.t === "V147CR61")!;
    let changed = false;
    const misread = edit(pages, (w) => {
      if (!changed && w.t === "350" && w.y0 > row9.y0 && w.y0 < row9.y0 + 0.02) { changed = true; return { ...w, t: "500h" }; }
      return w;
    });
    expect(changed).toBe(true);
    expect(problemsFor(misread).join(" ")).toMatch(/Model 9401A reads as .* on one row and .* on another/);
  });

  it("refuses a report dated in the future", () => {
    const future = edit(loadPages("112"), (w) => (w.t === "11/18/2026" ? { ...w, t: "12/18/2026" } : w));
    expect(problemsFor(future)).toContain("Report date 2026-12-18 is in the future");
  });

  it("maps look-alike letters from other alphabets back to plain letters", () => {
    expect(normalizeOcrToken("Ꮓ")).toBe("Z");
    expect(normalizeOcrToken("Ꭺ1Ꮮ")).toBe("A1L");
    expect(normalizeOcrToken("01M9-23")).toBe("01M9-23");
  });
});

describe("ocrPdfWithVision", () => {
  const page = { pages: [{ blocks: [{ paragraphs: [{ words: [{
    symbols: [{ text: "9" }, { text: "4" }, { text: "1" }, { text: "1" }, { text: "A" }],
    boundingBox: { normalizedVertices: [{ x: 0.1, y: 0.2 }, { x: 0.2, y: 0.2 }, { x: 0.2, y: 0.21 }, { x: 0.1, y: 0.21 }] },
  }] }] }] }] };

  it("asks for 5 pages at a time until every page is read", async () => {
    const requested: number[][] = [];
    const fakeFetch = (async (_url: string, init: { body: string }) => {
      const pages: number[] = JSON.parse(init.body).requests[0].pages;
      requested.push(pages);
      return { ok: true, status: 200, json: async () => ({ responses: [{ totalPages: 7, responses: pages.map(() => ({ fullTextAnnotation: page })) }] }) };
    }) as unknown as typeof fetch;

    const pages = await ocrPdfWithVision(Buffer.from("%PDF"), async () => "token", fakeFetch);
    expect(requested).toEqual([[1, 2, 3, 4, 5], [6, 7]]);
    expect(pages).toHaveLength(7);
    expect(pages[0][0].t).toBe("9411A");
  });

  const answering = (totalPages: number, returned: (pages: number[]) => number[]) =>
    (async (_url: string, init: { body: string }) => {
      const pages: number[] = JSON.parse(init.body).requests[0].pages;
      return { ok: true, status: 200, json: async () => ({ responses: [{ totalPages, responses: returned(pages).map(() => ({ fullTextAnnotation: page })) }] }) };
    }) as unknown as typeof fetch;

  it("throws when Vision returns fewer pages than the PDF has", async () => {
    await expect(ocrPdfWithVision(Buffer.from("%PDF"), async () => "token", answering(3, (p) => p.slice(0, 2))))
      .rejects.toThrow(/returned 2 of 3 pages/);
  });

  it("throws when Vision gives no page count or an absurd one", async () => {
    await expect(ocrPdfWithVision(Buffer.from("%PDF"), async () => "token", answering(0, (p) => p)))
      .rejects.toThrow(/no page count/);
    await expect(ocrPdfWithVision(Buffer.from("%PDF"), async () => "token", answering(80, (p) => p)))
      .rejects.toThrow(/80 pages/);
  });

  it("throws when Vision reports an error, so nothing is published", async () => {
    const fakeFetch = (async () => ({
      ok: false, status: 403, json: async () => ({ error: { message: "Cloud Vision API has not been used" } }),
    })) as unknown as typeof fetch;
    await expect(ocrPdfWithVision(Buffer.from("%PDF"), async () => "token", fakeFetch)).rejects.toThrow(/Vision OCR failed \(403\)/);
  });
});
