import { readFromStorage } from "@/lib/r2";
import { attachmentDisposition, downloadFileName } from "@/lib/download-name";
import { loadVendorEvidence } from "../../evidence";

/**
 * GET /v/[code]/unduh/[id] — saves one evidence file for the vendor.
 *
 * No session: the code is the key, as on the customer's page. Only a file the
 * evidence page itself lists is served (`loadVendorEvidence` filters with
 * `isVendorEvidence`), so the code opens nothing else on the ticket.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ code: string; id: string }> }) {
  const { code, id } = await params;
  const evidence = await loadVendorEvidence(code);
  const file = evidence?.files.find((f) => f.id === id);
  if (!evidence || !file) return Response.json({ error: "File tidak ditemukan." }, { status: 404 });

  let stored: Awaited<ReturnType<typeof readFromStorage>>;
  try {
    stored = await readFromStorage(file.file_url);
  } catch (err) {
    console.error("[vendor evidence download] storage read failed:", err);
    return Response.json({ error: "File sedang tidak bisa diambil. Coba lagi sebentar lagi." }, { status: 502 });
  }
  if (!stored) return Response.json({ error: "File tidak ditemukan." }, { status: 404 });

  const headers = new Headers({
    "Content-Type": stored.contentType,
    "Content-Disposition": attachmentDisposition(downloadFileName(file.file_url, `${evidence.rma_code} - ${file.label}`)),
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex",
  });
  if (stored.length !== null) headers.set("Content-Length", String(stored.length));
  return new Response(stored.body, { headers });
}
