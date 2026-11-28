/**
 * Cloud Function: processAllocationEmail
 *
 * HTTP endpoint that accepts extracted allocation PDF text,
 * parses Toyota DM Allocation format, and publishes a new
 * allocation snapshot to Firestore.
 *
 * Called by Google Apps Script when a new allocation email arrives.
 * Secured with a shared secret (API key) to prevent unauthorized access.
 */

import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { onRequest } from "firebase-functions/v2/https";
import { defineSecret } from "firebase-functions/params";
import { parseAllocationSource, AllocationVehicle } from "./allocationParser.js";
import { PDFParse } from "pdf-parse";
import {
  checkOcrAllocation,
  metadataAccessToken,
  ocrPdfWithVision,
  rebuildAllocationText,
  RebuiltAllocation,
} from "./allocationOcr.js";

const allocationApiKey = defineSecret("ALLOCATION_API_KEY");

// ─── Cloud Function ─────────────────────────────────────────────────────────

const ALLOCATION_SNAPSHOTS_COLLECTION = "allocationSnapshots";

export const processAllocationEmail = onRequest(
  { secrets: [allocationApiKey], cors: false },
  async (req, res) => {
    // Only accept POST
    if (req.method !== "POST") {
      res.status(405).json({ error: "Method not allowed" });
      return;
    }

    // Validate API key
    const providedKey = req.headers["x-api-key"] || req.body?.apiKey;
    if (!providedKey || providedKey !== allocationApiKey.value().trim()) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const { pdfText, pdfBase64, senderEmail, subject } = req.body;

    if (!pdfText && !pdfBase64) {
      res.status(400).json({ error: "Missing pdfText or pdfBase64" });
      return;
    }

    try {
      // Resolve PDF text — prefer base64 (server-side extraction), fall back to pre-extracted text
      let resolvedText: string;
      let ocr: RebuiltAllocation | null = null;
      if (pdfBase64) {
        const buffer = Buffer.from(pdfBase64, "base64");
        const parser = new PDFParse({ data: buffer });
        const parsed = await parser.getText();
        resolvedText = parsed.text;
        console.log(`[processAllocationEmail] Extracted ${resolvedText.length} chars from base64 PDF`);
        // "Print to PDF" files are pictures of the pages with no text inside: read them with OCR.
        if (!resolvedText || resolvedText.trim().length < 50) {
          const pages = await ocrPdfWithVision(buffer, () => metadataAccessToken());
          ocr = rebuildAllocationText(pages);
          resolvedText = ocr.text;
          console.log(
            `[processAllocationEmail] No text layer; OCR read ${pages.length} page(s), ${ocr.rows.length} row(s), ${resolvedText.length} chars`,
          );
        }
      } else {
        resolvedText = pdfText as string;
        console.log(`[processAllocationEmail] Using pre-extracted pdfText (${resolvedText.length} chars)`);
      }

      if (!resolvedText || resolvedText.trim().length < 50) {
        res.status(400).json({ error: "PDF text too short or empty after extraction" });
        return;
      }

      // Parse using the robust shared parser (same one used by the frontend)
      console.log(`[processAllocationEmail] Parsing from subject: ${subject ?? "(none)"}`);
      const parsed = parseAllocationSource(resolvedText);

      if (parsed.errors.length > 0) {
        console.error("[processAllocationEmail] Parser errors:", parsed.errors);
        res.status(400).json({ error: "Parser error", details: parsed.errors });
        return;
      }

      const { reportDate, vehicles, summary, itemCount } = parsed;

      // An OCR read is only published when every check passes; otherwise it stays off the board
      // and the watcher emails an alert, exactly as for any unreadable report.
      if (ocr) {
        const problems = checkOcrAllocation(ocr, parsed);
        if (problems.length > 0) {
          console.warn("[processAllocationEmail] OCR result failed checks:", problems);
          res.status(422).json({
            error: `This allocation is a scanned PDF and could not be read reliably, so it was not put on the board (${problems.join("; ")}). Add it with Update Allocation.`,
            problems,
          });
          return;
        }
      }

      console.log(`[processAllocationEmail] Parsed ${itemCount} vehicles, ${parsed.warnings.length} warning(s)`);
      if (parsed.warnings.length > 0) {
        console.warn("[processAllocationEmail] Parser warnings:", parsed.warnings);
      }

      if (vehicles.length === 0) {
        res.status(400).json({ error: "No vehicles found in allocation text" });
        return;
      }

      // Publish to Firestore (same pattern as allocationService.ts)
      const firestore = getFirestore();
      const snapshotsRef = firestore.collection(ALLOCATION_SNAPSHOTS_COLLECTION);

      // Mark previous latest as not latest
      const currentLatest = await snapshotsRef.where("isLatest", "==", true).get();

      // Never let an older allocation replace a newer one on the board (a retried
      // or forwarded old email). A re-send of the same report date is allowed,
      // because DSMs resend the same allocation with added units.
      const newestOnBoard = currentLatest.docs
        .map((doc) => doc.get("reportDate"))
        .filter((value): value is string => typeof value === "string" && value.length > 0)
        .sort()
        .pop();
      if (reportDate && newestOnBoard && reportDate < newestOnBoard) {
        console.warn(
          `[processAllocationEmail] Refusing older allocation reportDate=${reportDate}; board already has ${newestOnBoard}`,
        );
        res.status(409).json({
          error: `Older than the allocation on the board (this report ${reportDate}, board ${newestOnBoard})`,
        });
        return;
      }

      const batch = firestore.batch();

      currentLatest.docs.forEach((doc) => {
        batch.update(doc.ref, { isLatest: false });
      });

      // Create new snapshot
      const newRef = snapshotsRef.doc();
      batch.set(newRef, {
        reportDate,
        publishedAt: FieldValue.serverTimestamp(),
        publishedByUid: "apps-script-automation",
        publishedByEmail: senderEmail || "automation@priorityautomotive.com",
        itemCount,
        summary,
        vehicles: vehicles.map((v: AllocationVehicle) => ({
          ...v,
          bos: v.bos === "Y" ? "Y" : "N",
        })),
        isLatest: true,
        source: "email-automation",
        textSource: ocr ? "ocr" : "pdf-text",
        emailSubject: subject || null,
        parserWarnings: parsed.warnings.length > 0 ? parsed.warnings : null,
        // TTL: auto-delete after 90 days (Firestore TTL policy on this field)
        expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
      });

      await batch.commit();

      console.log(`[processAllocationEmail] Snapshot ${newRef.id} committed — ${itemCount} vehicles, reportDate=${reportDate}`);

      res.status(200).json({
        success: true,
        vehicleCount: vehicles.length,
        reportDate,
        snapshotId: newRef.id,
        textSource: ocr ? "ocr" : "pdf-text",
        warnings: parsed.warnings.length > 0 ? parsed.warnings : undefined,
      });
    } catch (error) {
      console.error("Failed to process allocation email:", error);
      res.status(500).json({
        error: "Failed to process allocation",
        message: error instanceof Error ? error.message : "Unknown error",
      });
    }
  },
);
