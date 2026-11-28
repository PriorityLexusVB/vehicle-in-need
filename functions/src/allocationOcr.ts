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
  /** Vision's confidence for the word, 0..1 */
  c?: number;
}

export interface OcrRow {
  rowNo: number | null;
  allocationNumber: string;
  /** Y/N read from the BOS column itself (the parser defaults a missing BOS to N) */
  bos: string | null;
  /** Lowest Vision confidence among the words that become board values */
  minKeyConfidence: number;
  issues: string[];
}

export interface RebuiltAllocation {
  text: string;
  rows: OcrRow[];
  allocationNumber: string;
  pagesWithHeader: number;
  pageCount: number;
  pageIssues: string[];
}

/** Words that become board values (model number and description, paint, color, BOS, arrival) must be read at least this surely. */
export const MIN_KEY_CONFIDENCE = 0.8;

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
          const c = typeof word.confidence === "number" ? word.confidence : undefined;
          out.push({ t: text, x: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys), c });
        }
      }
    }
  }
  return out;
}

const yc = (w: OcrWord) => (w.y0 + w.y1) / 2;
const isValueWord = (w: OcrWord) => /[A-Z0-9]/i.test(w.t);
const lowestConfidence = (words: OcrWord[]) => Math.min(1, ...words.filter(isValueWord).map((w) => w.c ?? 0));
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
  const pageIssues: string[] = [];

  pages.forEach((words, pageIndex) => {
    const pageNo = pageIndex + 1;
    const factory = words.find((w) => w.t === "Factory");
    if (!factory) {
      out.push(...groupIntoLines(words));
      pageIssues.push(`Page ${pageNo} has no allocation table`);
      return;
    }
    const hy = yc(factory);
    const onHeader = (t: string) => words.find((w) => w.t === t && Math.abs(yc(w) - hy) < 0.01);
    const H = {
      alloc: onHeader("Alloc"), model: onHeader("Model"), pi: onHeader("PI"), color: onHeader("Color"),
      seq: onHeader("Seq"), factory, ppos: onHeader("PPOS"), loc: onHeader("LOC"),
    };
    if (!H.alloc || !H.model || !H.color || !H.seq || !H.ppos || !H.loc) {
      out.push(...groupIntoLines(words));
      pageIssues.push(`Page ${pageNo}: column headings not all found`);
      return;
    }
    pagesWithHeader++;

    const preambleWords = words.filter((w) => yc(w) < hy - 0.004);
    const preamble = groupIntoLines(preambleWords);
    out.push(...preamble);
    const dateWords = preambleWords.filter((w) => /^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(w.t));
    const allocLabel = preambleWords.find((w) => /^Allocation/.test(w.t) && !/Application/.test(w.t));
    const allocDigits = allocLabel
      ? preambleWords.filter((w) => /^\d{2,4}$/.test(w.t) && Math.abs(yc(w) - yc(allocLabel)) < 0.006 && w.x > allocLabel.x)
      : [];
    if (dateWords.length === 0) pageIssues.push(`Page ${pageNo}: report date not found in the heading`);
    if (allocDigits.length === 0) pageIssues.push(`Page ${pageNo}: allocation number not found in the heading`);
    const headingConfidence = lowestConfidence([...dateWords, ...allocDigits]);
    if (headingConfidence < MIN_KEY_CONFIDENCE) {
      pageIssues.push(`Page ${pageNo}: OCR not sure of the report date or allocation number (confidence ${headingConfidence.toFixed(2)})`);
    }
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

    // Nothing may sit between the column headings and the first car except the "Dealer:" line.
    const firstTop = anchors.length ? anchors[0].y0 - (anchors[0].y1 - anchors[0].y0) * 0.6 : 1;
    for (const line of groupIntoLines(body.filter((w) => yc(w) < firstTop))) {
      if (!/^Dealer\b/i.test(line)) pageIssues.push(`Page ${pageNo}: unexpected text before the first car ("${line.slice(0, 40)}")`);
    }
    if (anchors.length === 0) pageIssues.push(`Page ${pageNo} has a table with no cars`);

    anchors.forEach((a, k) => {
      const h = a.y1 - a.y0;
      const lo = a.y0 - h * 0.6;
      const hi = k + 1 < anchors.length ? anchors[k + 1].y0 - h * 0.6 : 1;
      const band = body.filter((w) => yc(w) >= lo && yc(w) < hi);
      const main = band.filter((w) => Math.abs(yc(w) - yc(a)) < h * 0.6);
      const cont = band.filter((w) => !main.includes(w));

      const g: Record<Col, OcrWord[]> = { num: [], alloc: [], pre: [], color: [], pre2: [], fac: [], ppo: [], tail: [] };
      const desc: OcrWord[] = [], color: OcrWord[] = [], tailCont: OcrWord[] = [];
      for (const w of main) {
        const glued = /^([YN])([A-Z0-9]{2,4})$/.exec(w.t);
        if (glued && colOf(w) === "pre2" && w.x1 > B.factory + 0.005) {
          const split = w.x + (w.x1 - w.x) / w.t.length;
          g.pre2.push({ ...w, t: glued[1], x1: split });
          g.fac.push({ ...w, t: glued[2], x: split });
          continue;
        }
        g[colOf(w)].push(w);
      }
      const issues: string[] = [];
      for (const w of cont) {
        const c = colOf(w);
        // A second row number, arrival or paint code under this car means two rows ran together.
        if ((c === "num" && /^\d{1,3}$/.test(w.t)) || (c === "tail" && /^(\d{1,2}-\d{2}|PORT)$/.test(w.t)) ||
          (c === "color" && /^[0-9A-Z]{3,4}-\d{2}$/.test(w.t))) {
          issues.push(`looks merged with another row ("${w.t}")`);
        }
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

      // BOS is read from its own column: the parser would quietly turn a lost Y into N.
      const seqBos = [...g.pre2].sort((p, q) => p.x - q.x);
      const bosWords = seqBos.filter((w) => /^[YN]$/.test(w.t));
      const bos = bosWords.length === 1 ? bosWords[0].t : null;
      if (!seqBos.some((w) => /^\d{4,5}$/.test(w.t))) issues.push("sequence number not read");

      const locWord = [...g.tail].sort((p, q) => p.x - q.x)[0];
      const keyWords = [a, ...desc, ...g.color, ...color, ...bosWords, ...(locWord ? [locWord] : [])];
      const minKeyConfidence = lowestConfidence(keyWords);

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
      rows.push({ rowNo, allocationNumber: rowAlloc, bos, minKeyConfidence, issues });
    });
  });

  return { text: out.join("\n"), rows, allocationNumber, pagesWithHeader, pageCount: pages.length, pageIssues };
}

/**
 * Checks an OCR'd allocation must pass before it may be published. Any problem keeps the
 * report off the board (the watcher then emails an alert), so a misread can never reach it.
 */
export function checkOcrAllocation(
  rebuilt: RebuiltAllocation,
  parsed: { reportDate: string | null | undefined; vehicles: AllocationVehicle[]; warnings: string[]; errors: string[] },
  now: Date = new Date(),
): string[] {
  const problems: string[] = [];
  const n = rebuilt.rows.length;
  if (rebuilt.pagesWithHeader === 0) problems.push("No allocation table found on any page");
  problems.push(...rebuilt.pageIssues);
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
  rebuilt.rows.forEach((row, i) => {
    const label = `Row ${row.rowNo ?? i + 1}`;
    for (const issue of row.issues) problems.push(`${label}: ${issue}`);
    if (!row.bos) problems.push(`${label}: BOS (Y/N) not read`);
    else if (parsed.vehicles[i] && parsed.vehicles[i].bos !== row.bos) {
      problems.push(`${label}: BOS read as ${row.bos} but parsed as ${parsed.vehicles[i].bos}`);
    }
    if (row.minKeyConfidence < MIN_KEY_CONFIDENCE) {
      problems.push(`${label}: OCR not sure of a key value (confidence ${row.minKeyConfidence.toFixed(2)})`);
    }
  });
  const noColor = parsed.vehicles.filter((v) => !v.color || !/^[0-9A-Z]{3} \S/.test(v.color)).length;
  if (noColor > 0) problems.push(`${noColor} car(s) without a paint code and color name`);
  // One model number must mean the same model and grade on every row.
  const modelBySource = new Map<string, string>();
  for (const v of parsed.vehicles) {
    if (!v.sourceCode) continue;
    const model = `${v.code} ${v.grade}`;
    const seen = modelBySource.get(v.sourceCode);
    if (seen === undefined) modelBySource.set(v.sourceCode, model);
    else if (seen !== model) problems.push(`Model ${v.sourceCode} reads as "${seen}" on one row and "${model}" on another`);
  }
  // The same paint code must carry the same color name on every row.
  const nameByPaint = new Map<string, string>();
  for (const v of parsed.vehicles) {
    const m = /^([0-9A-Z]{3}) (.+)$/.exec(v.color ?? "");
    if (!m) continue;
    const seen = nameByPaint.get(m[1]);
    const name = m[2];
    if (seen === undefined) { nameByPaint.set(m[1], name); continue; }
    const sameName = seen === name || seen.startsWith(`${name} `) || name.startsWith(`${seen} `);
    if (!sameName) problems.push(`Paint ${m[1]} is "${seen}" on one row and "${name}" on another`);
    else if (name.length > seen.length) nameByPaint.set(m[1], name);
  }
  if (parsed.reportDate) {
    const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    if (parsed.reportDate > tomorrow) problems.push(`Report date ${parsed.reportDate} is in the future`);
  }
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
  for (let first = 1; first <= totalPages; first += 5) {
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
    if (!(totalPages > 0)) throw new Error("Vision OCR returned no page count");
    if (totalPages > 50) throw new Error(`PDF has ${totalPages} pages; an allocation is never that long`);
    for (const page of file?.responses ?? []) {
      if (page.error) throw new Error(`Vision OCR failed on a page: ${page.error.message}`);
      pages.push(wordsFromVisionPage(page.fullTextAnnotation));
    }
  }
  // Every page must come back: a missing page would silently drop its cars.
  if (pages.length !== totalPages) throw new Error(`Vision OCR returned ${pages.length} of ${totalPages} pages`);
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
