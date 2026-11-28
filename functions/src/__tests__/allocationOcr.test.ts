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

  it("throws when Vision reports an error, so nothing is published", async () => {
    const fakeFetch = (async () => ({
      ok: false, status: 403, json: async () => ({ error: { message: "Cloud Vision API has not been used" } }),
    })) as unknown as typeof fetch;
    await expect(ocrPdfWithVision(Buffer.from("%PDF"), async () => "token", fakeFetch)).rejects.toThrow(/Vision OCR failed \(403\)/);
  });
});
