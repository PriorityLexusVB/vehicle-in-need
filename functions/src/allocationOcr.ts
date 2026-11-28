/**
 * allocationOcr.ts — read text-less allocation PDFs with Google Cloud Vision.
 *
 * Since Allocation 111 (Nov 2026) the DSM's PDFs are made with "Microsoft: Print To PDF":
 * pictures of the pages with no text inside, so pdf-parse returns nothing. This module:
 *   1. sends the PDF to Cloud Vision OCR (DOCUMENT_TEXT_DETECTION, plain OCR: it reads
 *      characters off the page and never invents text),
 *   2. rebuilds each car row from the word positions, column by column, into the same
 *      text layout as a normal PDF, so the existing parser reads it unchanged,
 *   3. checks the result before anything is published (see checkOcrAllocation).
 */

import type { AllocationVehicle } from "./allocationParser.js";

export interface OcrWord {
  t: string;
  x: number;
  x1: number;
  y0: number;
  y1: number;
}

export interface OcrRow {
  rowNo: number | null;
  allocationNumber: string;
}

export interface RebuiltAllocation {
  text: string;
  rows: OcrRow[];
  allocationNumber: string;
  pagesWithHeader: number;
  pageCount: number;
}

// Vision sometimes returns look-alike letters from other alphabets (e.g. Cherokee "Ꮓ" for "Z").
const CONFUSABLES: Record<string, string> = {
  Ꭺ: "A", Ᏼ: "B", Ꮯ: "C", Ꭰ: "D", Ꭼ: "E", Ꮐ: "G", Ꮋ: "H", Ꭵ: "I", Ꭻ: "J", Ꮶ: "K", Ꮮ: "L", Ꮇ: "M",
  Ꮲ: "P", Ꮢ: "R", Ꮪ: "S", Ꭲ: "T", Ꮩ: "V", Ꮃ: "W", Ꮓ: "Z",
  Α: "A", Β: "B", Ε: "E", Ζ: "Z", Η: "H", Ι: "I", Κ: "K", Μ: "M", Ν: "N", Ο: "O", Ρ: "P", Τ: "T", Υ: "Y", Χ: "X",
  А: "A", В: "B", Е: "E", К: "K", М: "M", Н: "H", О: "O", Р: "P", С: "C", Т: "T", Х: "X", У: "Y",
};
export function normalizeOcrToken(text: string): string {
  return Array.from(text.normalize("NFKC")).map((ch) => CONFUSABLES[ch] ?? ch).join("");
}

/** Pull words with their boxes out of one page of a Vision fullTextAnnotation. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function wordsFromVisionPage(fullTextAnnotation: any): OcrWord[] {
  const out: OcrWord[] = [];
  for (const page of fullTextAnnotation?.pages ?? []) {
    for (const block of page.blocks ?? []) {
      for (const paragraph of block.paragraphs ?? []) {
        for (const word of paragraph.words ?? []) {
          const v: Array<{ x?: number; y?: number }> = word.boundingBox?.normalizedVertices ?? [];
          if (v.length < 4) continue;
          const xs = v.map((p) => p.x ?? 0);
          const ys = v.map((p) => p.y ?? 0);
          const text = normalizeOcrToken((word.symbols ?? []).map((s: { text?: string }) => s.text ?? "").join(""));
          if (!text) continue;
          out.push({ t: text, x: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) });
        }
      }
    }
  }
  return out;
}

const yc = (w: OcrWord) => (w.y0 + w.y1) / 2;
const inReadingOrder = (words: OcrWord[]) =>
  [...words].sort((a, b) => (Math.abs(yc(a) - yc(b)) > 0.004 ? yc(a) - yc(b) : a.x - b.x)).map((w) => w.t);
const tidy = (s: string) =>
  s.replace(/[()]/g, " ").replace(/\s+\/\s*/g, "/ ").replace(/\s+-\s*/g, "-").replace(/\s+\+/g, "+").replace(/\s+/g, " ").trim();
const splitCodes = (tokens: string[]) => tokens.flatMap((t) => t.split(/[.,]/)).filter(Boolean);

function groupIntoLines(words: OcrWord[]): string[] {
  const lines: Array<{ c: number; w: OcrWord[] }> = [];
  for (const w of [...words].sort((a, b) => yc(a) - yc(b))) {
    const line = lines.find((l) => Math.abs(l.c - yc(w)) < 0.006);
    if (line) line.w.push(w);
    else lines.push({ c: yc(w), w: [w] });
  }
  return lines.map((l) => l.w.sort((a, b) => a.x - b.x).map((w) => w.t).join(" "));
}

/**
 * Rebuild "Allocation Status By Dealer" pages into parser-ready text.
 * Each car is anchored on its model number (e.g. 9452A) in the Model column; every word between
 * one anchor and the next belongs to that car, and its column comes from the page's header row.
 */
export function rebuildAllocationText(pages: OcrWord[][]): RebuiltAllocation {
  const out: string[] = [];
  const rows: OcrRow[] = [];
  let allocationNumber = "";
  let pagesWithHeader = 0;
  let expected = 1;

  for (const words of pages) {
    const factory = words.find((w) => w.t === "Factory");
    if (!factory) {
      out.push(...groupIntoLines(words));
      continue;
    }
    const hy = yc(factory);
    const onHeader = (t: string) => words.find((w) => w.t === t && Math.abs(yc(w) - hy) < 0.01);
    const H = {
      alloc: onHeader("Alloc"), model: onHeader("Model"), pi: onHeader("PI"), color: onHeader("Color"),
      seq: onHeader("Seq"), factory, ppos: onHeader("PPOS"), loc: onHeader("LOC"),
    };
    if (!H.alloc || !H.model || !H.color || !H.seq || !H.ppos || !H.loc) {
      out.push(...groupIntoLines(words));
      continue;
    }
    pagesWithHeader++;

    const preamble = groupIntoLines(words.filter((w) => yc(w) < hy - 0.004));
    out.push(...preamble);
    const pageAlloc = (preamble.join(" ").match(/Allocation\s*#\s*:?\s*(\d{2,4})/) ?? [])[1] ?? "";
    if (pageAlloc && !allocationNumber) allocationNumber = pageAlloc;

    const B = {
      alloc: H.alloc.x - 0.006,
      model: H.model.x - 0.01,
      color: (H.pi ? H.pi.x1 : H.color.x - 0.05) + 0.015,
      seq: H.seq.x - 0.01,
      factory: H.factory.x - 0.005,
      ppos: H.ppos.x - 0.01,
      loc: H.loc.x - 0.01,
    };
    type Col = "num" | "alloc" | "pre" | "color" | "pre2" | "fac" | "ppo" | "tail";
    const colOf = (w: OcrWord): Col =>
      w.x < B.alloc ? "num" : w.x < B.model ? "alloc" : w.x < B.color ? "pre" : w.x < B.seq ? "color"
        : w.x < B.factory ? "pre2" : w.x < B.ppos ? "fac" : w.x < B.loc ? "ppo" : "tail";

    const body = words.filter((w) => yc(w) > hy + 0.004 && !/^Page$/.test(w.t));
    const anchors = body
      .filter((w) => /^\d{4}[A-Z]$/.test(w.t) && Math.abs(w.x - H.model!.x) < 0.03)
      .sort((a, b) => yc(a) - yc(b));

    anchors.forEach((a, k) => {
      const h = a.y1 - a.y0;
      const lo = a.y0 - h * 0.6;
      const hi = k + 1 < anchors.length ? anchors[k + 1].y0 - h * 0.6 : 1;
      const band = body.filter((w) => yc(w) >= lo && yc(w) < hi);
      const main = band.filter((w) => Math.abs(yc(w) - yc(a)) < h * 0.6);
      const cont = band.filter((w) => !main.includes(w));

      const g: Record<Col, OcrWord[]> = { num: [], alloc: [], pre: [], color: [], pre2: [], fac: [], ppo: [], tail: [] };
      const desc: OcrWord[] = [], color: OcrWord[] = [], tailCont: OcrWord[] = [];
      for (const w of main) g[colOf(w)].push(w);
      for (const w of cont) {
        const c = colOf(w);
        if (c === "num" || c === "alloc" || c === "pre") desc.push(w);
        else if (c === "color") color.push(w);
        else if (c === "fac" || c === "ppo") g[c].push(w);
        else if (c === "tail") tailCont.push(w);
      }

      // Row number: OCR can add stray marks next to it, so prefer the number that continues the sequence.
      const nums = inReadingOrder(g.num).filter((t) => /^\d{1,3}$/.test(t));
      const rowText = nums.includes(String(expected)) ? String(expected) : nums[nums.length - 1];
      const rowNo = rowText ? Number(rowText) : null;
      if (rowNo !== null) expected = rowNo + 1;
      // Every row of a report carries the same allocation number; OCR sometimes skips it.
      const rowAlloc = inReadingOrder(g.alloc).join("").replace(/\D/g, "") || pageAlloc;

      const tail = inReadingOrder(g.tail);
      const tailMore = inReadingOrder(tailCont);
      // A replacement VIN in the DM note wraps onto the next line; join it back into one token.
      const last = tail[tail.length - 1];
      if (last && tailMore.length && /^[A-Z0-9]+$/.test(last) && /^[A-Z0-9]+$/.test(tailMore[0]) && (last + tailMore[0]).length === 17) {
        tail[tail.length - 1] = last + tailMore.shift();
      }

      out.push([
        rowText ?? "?", rowAlloc, ...inReadingOrder(g.pre), ...inReadingOrder(g.color), ...inReadingOrder(g.pre2),
        ...splitCodes(inReadingOrder(g.fac)), ...splitCodes(inReadingOrder(g.ppo)), ...tail, ...tailMore,
      ].join(" "));
      if (desc.length) out.push(`( ${tidy(inReadingOrder(desc).join(" "))} )`);
      if (color.length) out.push(`( ${tidy(inReadingOrder(color).join(" "))} )`);
      rows.push({ rowNo, allocationNumber: rowAlloc });
    });
  }

  return { text: out.join("\n"), rows, allocationNumber, pagesWithHeader, pageCount: pages.length };
}

/**
 * Checks an OCR'd allocation must pass before it may be published. Any problem keeps the
 * report off the board (the watcher then emails an alert), so a misread can never reach it.
 */
export function checkOcrAllocation(
  rebuilt: RebuiltAllocation,
  parsed: { reportDate: string | null | undefined; vehicles: AllocationVehicle[]; warnings: string[]; errors: string[] },
): string[] {
  const problems: string[] = [];
  const n = rebuilt.rows.length;
  if (rebuilt.pagesWithHeader === 0) problems.push("No allocation table found on any page");
  if (!rebuilt.allocationNumber) problems.push("Allocation number not found in the page header");
  if (!parsed.reportDate) problems.push("Report date not found");
  if (n === 0) problems.push("No car rows found");
  const outOfOrder = rebuilt.rows.findIndex((r, i) => r.rowNo !== i + 1);
  if (outOfOrder >= 0) problems.push(`Row numbers are not 1..${n} in order (problem at row ${outOfOrder + 1})`);
  const otherAlloc = rebuilt.rows.filter((r) => r.allocationNumber !== rebuilt.allocationNumber).length;
  if (otherAlloc > 0) problems.push(`${otherAlloc} row(s) show a different allocation number`);
  if (parsed.errors.length > 0) problems.push(`Parser errors: ${parsed.errors.join("; ")}`);
  if (parsed.warnings.length > 0) problems.push(`Parser warnings: ${parsed.warnings.join("; ")}`);
  if (parsed.vehicles.length !== n) problems.push(`Read ${parsed.vehicles.length} car(s) from ${n} row(s)`);
  const badBos = parsed.vehicles.filter((v) => v.bos !== "Y" && v.bos !== "N").length;
  if (badBos > 0) problems.push(`${badBos} car(s) without a Y/N BOS value`);
  const noColor = parsed.vehicles.filter((v) => !v.color || !/^[0-9A-Z]{3} \S/.test(v.color)).length;
  if (noColor > 0) problems.push(`${noColor} car(s) without a paint code and color name`);
  return problems;
}

/** Plain OCR of a PDF with Cloud Vision, 5 pages per request (the synchronous limit). */
export async function ocrPdfWithVision(
  pdf: Buffer,
  getAccessToken: () => Promise<string>,
  fetchImpl: typeof fetch = fetch,
): Promise<OcrWord[][]> {
  const token = await getAccessToken();
  const content = pdf.toString("base64");
  const pages: OcrWord[][] = [];
  let totalPages = Infinity;
  for (let first = 1; first <= totalPages && first <= 50; first += 5) {
    const pageNumbers = [first, first + 1, first + 2, first + 3, first + 4].filter((p) => p <= totalPages);
    const res = await fetchImpl("https://vision.googleapis.com/v1/files:annotate", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        requests: [{
          inputConfig: { mimeType: "application/pdf", content },
          features: [{ type: "DOCUMENT_TEXT_DETECTION" }],
          pages: pageNumbers,
        }],
      }),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const body: any = await res.json();
    if (!res.ok || body.error) {
      throw new Error(`Vision OCR failed (${res.status}): ${body.error?.message ?? "no details"}`);
    }
    const file = body.responses?.[0];
    if (file?.error) throw new Error(`Vision OCR failed: ${file.error.message}`);
    totalPages = Number(file?.totalPages ?? 0);
    for (const page of file?.responses ?? []) {
      if (page.error) throw new Error(`Vision OCR failed on a page: ${page.error.message}`);
      pages.push(wordsFromVisionPage(page.fullTextAnnotation));
    }
  }
  return pages;
}

/** Access token for the function's own service account, from the Cloud Run metadata server. */
export async function metadataAccessToken(fetchImpl: typeof fetch = fetch): Promise<string> {
  const res = await fetchImpl(
    "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
    { headers: { "Metadata-Flavor": "Google" } },
  );
  if (!res.ok) throw new Error(`Could not get a service account token (${res.status})`);
  const body = (await res.json()) as { access_token?: string };
  if (!body.access_token) throw new Error("Service account token missing");
  return body.access_token;
}
