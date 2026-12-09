import { requirePage } from "@/lib/page-access";
import { requestNow } from "@/lib/clock";
import { inScope, storeScopeFor } from "@/lib/store-scope-server";
import EditTicketButton from "@/components/tickets/EditTicketButton";
import { loadTicketEdit } from "@/lib/ticket-edit-server";
import { BackButton } from "@/components/app/BackButton";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { formatDateTime } from "@/lib/utils";
import RmaStatusCard, { RmaStatusBadge } from "@/components/rma/RmaStatusCard";
import RmaActionPanel from "./RmaActionPanel";
import ClaimStock, { ClaimStockShell } from "./ClaimStock";
import FilePreview from "@/components/ui/FilePreview";
import { GalleryTrigger, MediaGallery } from "@/components/app/MediaGallery";
import { downloadHref } from "@/lib/download-name";
import { attachmentKindLabel } from "@/lib/attachment-kind";
import { vendorLocationText } from "@/lib/vendors";
import { Download, FileText, Film } from "lucide-react";
import { isAdminRole } from "@/lib/admin-roles";
import { canActOnRma, isTerminalRmaStatus } from "@/lib/rma/state-machine";
import { OWNERSHIP_TEXT, isSwitchedToStore, stockDataPending } from "@/lib/rma/ownership-change";
import OwnershipButton from "./OwnershipButton";
import StockDataButton from "./StockDataButton";
import DeskNoteField from "./DeskNoteField";
import VendorSendPanel from "./VendorSendPanel";
import { offersVendorSend, vendorContactChannels } from "@/lib/rma/vendor-send";
import { mayEditDeskNote } from "@/lib/rma/desk-note";
import { intakeCondition } from "@/lib/ticket-edit";
import { notesToPlainText } from "@/lib/plain-text";
import { accessFor } from "@/lib/access-server";
import { customerNameMissing, directClaimMissing, stageIsAtVendor, wibDay } from "@/lib/rma/direct-claim";
import DirectClaimDataButton from "./DirectClaimDataButton";

export const metadata = { title: "Detail Case RMA — HNS IT Center" };

/** Label + value pair, matching the ticket detail pages. */
function Field({ label, value, mono = false }: { label: string; value: string | null | undefined; mono?: boolean }) {
  if (!value) return null;
  return (
    <div>
      <p className="text-xs text-muted-foreground mb-1">{label}</p>
      <p className="font-medium whitespace-pre-line" style={{ wordBreak: "break-word", fontFamily: mono ? "ui-monospace, monospace" : undefined }}>
        {value}
      </p>
    </div>
  );
}

const LAMPIRAN_LABEL: Record<string, string> = {
  image: "Foto",
  video: "Video",
  pdf: "Dokumen",
};

export default async function RmaCasePage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requirePage("page_rma_dashboard", "page_rma_claims");
  const { id } = await params;

  const rmaCase = await db.rmaCase.findUnique({
    where: { id },
    select: {
      id: true,
      rma_code: true,
      status: true,
      unit_ownership: true,
      stock_origin: true,
      stock_transfer_number: true,
      customer_ticket_number: true,
      purchase_invoice_url: true,
      sn_verified: true,
      physical_condition: true,
      fault_description: true,
      test_result: true,
      hold_reason: true,
      recommended_eligible: true,
      recommendation_note: true,
      vendor_name: true,
      vendor_id: true,
      vendor: { select: { location: true, contact: true } },
      vendor_rma_number: true,
      shipping_tracking: true,
      submitted_at: true,
      decision: true,
      decision_notes: true,
      replacement_sn: true,
      decided_at: true,
      unit_received_at: true,
      closed_at: true,
      desk_note: true,
      desk_note_at: true,
      desk_note_by_name: true,
      direct_entry: true,
      legacy_claim_code: true,
      handed_over_at: true,
      handed_over_by: { select: { id: true, name: true } },
      handler: { select: { id: true, name: true } },
      events: {
        orderBy: { created_at: "asc" },
        select: {
          id: true,
          from_status: true,
          to_status: true,
          note: true,
          created_at: true,
          actor: { select: { id: true, name: true } },
        },
      },
      ticket: {
        select: {
          id: true,
          store_location_id: true,
          ticket_code: true,
          status: true,
          created_at: true,
          customer_name: true,
          customer_phone: true,
          device_name: true,
          device_sku: true,
          device_brand: true,
          device_catalog_item_id: true,
          device_sn: true,
          device_type: true,
          accessories: true,
          device_condition: true,
          warranty_status: true,
          notes: true,
          store_location: { select: { name: true, code: true } },
          technician: { select: { id: true, name: true } },
          warranty_detail: { select: { purchase_date: true } },
          // The technician's examination evidence. Without this the RMA desk
          // decides whether to send a unit to a vendor having seen nothing but
          // three lines of typed text.
          attachments: {
            orderBy: { created_at: "asc" },
            select: { id: true, file_url: true, file_type: true, kind: true, created_at: true },
          },
        },
      },
    },
  });

  // The claim vendors on the list, offered when the case is sent out. A name
  // typed instead joins the list (transitionRmaAction).
  const claimVendors = await db.vendor.findMany({
    where: { is_active: true, handles_claims: true },
    orderBy: { name: "asc" },
    select: { id: true, name: true, location: true },
  });


  // A kepala toko reads only the stores they hold.
  if (!rmaCase || !inScope(await storeScopeFor(session), rmaCase.ticket.store_location_id)) notFound();
  // Switched to Klaim Toko by RMA: its stock data is filled here, later (lib/rma/ownership-change.ts).
  const mayEditOwnership = session.role === "RMA" || isAdminRole(session.role);
  const switchedToStore = isSwitchedToStore(rmaCase.unit_ownership, rmaCase.events);

  const { ticket } = rmaCase;
  // Klaim langsung: entered at the desk without the technician's check, often
  // from old notes, so it may still lack data that is completed here.
  const directMissing = rmaCase.direct_entry ? directClaimMissing(rmaCase) : [];
  const directAccess = rmaCase.direct_entry && canActOnRma(session.role) ? await accessFor(session.userId) : null;
  const mayCompleteDirect = Boolean(directAccess?.can("page_rma_direct_claim"));
  const ticketEdit = await loadTicketEdit(session.userId, ticket.id);

  // The invoice is rendered on its own above; showing it again in the list
  // would just be the same file twice.
  const otherAttachments = ticket.attachments.filter(
    (a) => a.file_url !== rmaCase.purchase_invoice_url
  );

  // The clock, read once for the request, for the RMA card's durations.
  const rmaNow = requestNow();
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "1.5rem" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: "1rem" }}>
        <div>
          <BackButton fallback="/rma/dashboard" />
          <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", flexWrap: "wrap" }}>
            <h1 style={{ fontSize: "1.25rem", fontFamily: "ui-monospace, monospace" }}>{rmaCase.rma_code}</h1>
            <RmaStatusBadge status={rmaCase.status} />
            {rmaCase.direct_entry && (
              <span
                className="rounded-full border border-tone-cyan-border bg-tone-cyan-bg text-xs font-medium text-tone-cyan-fg"
                style={{ padding: "0.125rem 0.5rem" }}
                title="Dibuat langsung di meja RMA, tanpa pemeriksaan teknisi"
              >
                Klaim langsung
              </span>
            )}
          </div>
          <p style={{ color: "var(--text-muted)", marginTop: "0.25rem" }}>
            Tiket #{ticket.ticket_code} • {ticket.device_type.replace(/_/g, " ")}
          </p>
        </div>
      </div>

      <div className="ticket-detail-grid">
        <div style={{ display: "flex", flexDirection: "column", gap: "1.5rem" }}>
          <div className="card">
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: "0.75rem", marginBottom: "1rem" }}>
              <h3 style={{ margin: 0 }}>Tiket Asal</h3>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem" }}>
                {mayCompleteDirect && (
                  <DirectClaimDataButton
                    rmaCaseId={rmaCase.id}
                    rmaCode={rmaCase.rma_code}
                    store={rmaCase.unit_ownership === "store_stock"}
                    wentOut={stageIsAtVendor(rmaCase.status) || (rmaCase.status === "closed" && rmaCase.decision !== null)}
                    hasDecision={rmaCase.decision !== null}
                    mayBackdate={Boolean(directAccess?.can("rma_backdate"))}
                    today={wibDay(rmaNow)}
                    vendorNames={claimVendors.map((v) => v.name)}
                    missing={directMissing.length}
                    values={{
                      customer_name: customerNameMissing(ticket.customer_name) ? "" : (ticket.customer_name ?? ""),
                      customer_phone: ticket.customer_phone ?? "",
                      device_sn: ticket.device_sn ?? "",
                      stock_origin: rmaCase.stock_origin ?? "",
                      stock_transfer_number: rmaCase.stock_transfer_number ?? "",
                      vendor_name: rmaCase.vendor_name ?? "",
                      vendor_rma_number: rmaCase.vendor_rma_number ?? "",
                      customer_ticket_number: rmaCase.customer_ticket_number ?? "",
                      shipping_tracking: rmaCase.shipping_tracking ?? "",
                      legacy_claim_code: rmaCase.legacy_claim_code ?? "",
                      claim_date: wibDay(ticket.created_at.getTime()),
                      submitted_date: rmaCase.submitted_at ? wibDay(rmaCase.submitted_at.getTime()) : "",
                      decided_date: rmaCase.decided_at ? wibDay(rmaCase.decided_at.getTime()) : "",
                    }}
                  />
                )}
                {ticketEdit && <EditTicketButton {...ticketEdit} />}
              </div>
            </div>
            {directMissing.length > 0 && (
              <div
                className="rounded-md border border-tone-amber-border bg-tone-amber-bg text-sm text-tone-amber-fg"
                style={{ padding: "0.625rem 0.75rem", marginBottom: "1rem" }}
              >
                <p className="font-medium">Klaim langsung — data yang belum diisi</p>
                <p style={{ marginTop: "0.125rem" }}>{directMissing.join(" · ")}</p>
              </div>
            )}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "1rem" }}>
              <Field label="Kode Tiket" value={ticket.ticket_code} mono />
              <Field label="Kode Klaim Lama" value={rmaCase.legacy_claim_code} mono />
              <Field label="Status Tiket" value={ticket.status.replace(/_/g, " ")} />
              <Field label="Customer" value={ticket.customer_name} />
              <Field label="Telepon" value={ticket.customer_phone} />
              {/* Always shown: a claim opened before the name was required can
                  carry none, and a hidden row read as "the catalogue lost it". */}
              {ticket.device_name?.trim() ? (
                <Field label="Perangkat" value={ticket.device_name} />
              ) : (
                <div>
                  <p className="text-xs text-muted-foreground mb-1">Perangkat</p>
                  <p className="font-medium text-tone-amber-fg">
                    Belum diisi{ticketEdit ? " — isi lewat Ubah data tiket" : ""}
                  </p>
                </div>
              )}
              <Field label="Brand" value={ticket.device_brand} />
              {ticket.device_sku && <Field label="SKU (katalog Accurate)" value={ticket.device_sku} mono />}
              <Suspense fallback={<ClaimStockShell value="Memuat…" muted />}>
                <ClaimStock catalogItemId={ticket.device_catalog_item_id} userId={session.userId} />
              </Suspense>
              <Field label="Kategori" value={ticket.device_type.replace(/_/g, " ")} />
              <Field label="Serial Number" value={ticket.device_sn} mono />
              {/* What the customer brought in, as recorded at intake and as
                  corrected through "Ubah data tiket" — not the technician's
                  examination, which is in the RMA card's own fields. */}
              <Field label="Kelengkapan" value={ticket.accessories} />
              <Field label="Kondisi Unit (saat masuk)" value={intakeCondition(ticket)} />
              <Field label="Keluhan (saat masuk)" value={notesToPlainText(ticket.notes) || null} />
              <Field
                label="Tanggal Pembelian"
                value={
                  ticket.warranty_detail?.purchase_date
                    ? new Date(ticket.warranty_detail.purchase_date).toLocaleDateString("id-ID")
                    : null
                }
              />
              <Field label="Toko" value={ticket.store_location?.name} />
              {/* Only meaningful for a unit taken from store stock; Field hides
                  itself when the value is empty, so a customer's own unit shows
                  neither row. stock_origin was selected but never rendered
                  before this. */}
              <div>
                <p className="text-xs text-muted-foreground mb-1">Kepemilikan</p>
                <p className="font-medium">
                  {OWNERSHIP_TEXT[rmaCase.unit_ownership]}
                  {switchedToStore && <span className="font-normal text-muted-foreground"> · diubah RMA</span>}
                </p>
                {switchedToStore && stockDataPending(rmaCase) && (
                  <p
                    className="rounded-md border border-tone-amber-border bg-tone-amber-bg text-xs font-medium text-tone-amber-fg"
                    style={{ marginTop: "0.375rem", padding: "0.25rem 0.5rem", fontSize: "0.75rem", lineHeight: 1.4 }}
                  >
                    Asal stok dan nomor pemindahan stok belum diisi
                  </p>
                )}
                {mayEditOwnership && (switchedToStore || !isTerminalRmaStatus(rmaCase.status)) && (
                  <div style={{ marginTop: "0.5rem", display: "flex", flexWrap: "wrap", gap: "0.5rem" }}>
                    {switchedToStore && (
                      <StockDataButton
                        rmaCaseId={rmaCase.id}
                        rmaCode={rmaCase.rma_code}
                        stockOrigin={rmaCase.stock_origin}
                        transferNumber={rmaCase.stock_transfer_number}
                      />
                    )}
                    {!isTerminalRmaStatus(rmaCase.status) && (
                      <OwnershipButton rmaCaseId={rmaCase.id} rmaCode={rmaCase.rma_code} current={rmaCase.unit_ownership} />
                    )}
                  </div>
                )}
              </div>
              <Field label="Asal Stok" value={rmaCase.stock_origin} />
              <Field
                label="Nomor Pemindahan Stok"
                value={rmaCase.stock_transfer_number}
                mono
              />
              {/* Selected here since the case page was written, but never
                  rendered until now: the desk typed a supplier claim number at
                  handover to the vendor and then had no way to read it back. */}
              <Field label="Vendor" value={rmaCase.vendor_name} />
              <Field label="Lokasi Vendor" value={vendorLocationText(rmaCase.vendor?.location)} />
              <Field label="Nomor Klaim Pemasok" value={rmaCase.vendor_rma_number} mono />
              <Field label="Nomor Tiket User" value={rmaCase.customer_ticket_number} mono />
              <Field label="Teknisi" value={ticket.technician?.name} />
              <Field label="Tiket Dibuat" value={formatDateTime(ticket.created_at)} />
              <DeskNoteField
                rmaCaseId={rmaCase.id}
                rmaCode={rmaCase.rma_code}
                note={rmaCase.desk_note}
                updatedBy={rmaCase.desk_note_by_name}
                updatedAt={rmaCase.desk_note_at ? formatDateTime(rmaCase.desk_note_at) : null}
                mayEdit={mayEditDeskNote(session.role)}
              />
            </div>

            {rmaCase.purchase_invoice_url && (
              <div style={{ marginTop: "1.25rem" }}>
                <FilePreview
                  url={rmaCase.purchase_invoice_url}
                  label="Lihat Nota Pembelian"
                  title={`Nota Pembelian — ${ticket.ticket_code}`}
                  downloadName={`${rmaCase.rma_code} - Nota Pembelian`}
                  inlineDownload
                />
              </div>
            )}

            {/* The technician's read on the unit they physically held. Advisory:
                it must not gate a transition, preselect the desk's choice, or
                reach the public page. */}
            {rmaCase.recommended_eligible !== null && (
              <div
                style={{
                  marginTop: "1.25rem",
                  padding: "0.85rem 1rem",
                  borderRadius: "var(--radius-md, 10px)",
                  background: rmaCase.recommended_eligible ? "#f0fdf4" : "#fffbeb",
                  border: `1px solid ${rmaCase.recommended_eligible ? "#bbf7d0" : "#fde68a"}`,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "0.5rem",
                    flexWrap: "wrap",
                  }}
                >
                  <span style={{ fontSize: "0.8125rem", fontWeight: 600 }}>
                    Rekomendasi Teknisi
                  </span>
                  <span
                    style={{
                      fontSize: "0.75rem",
                      fontWeight: 700,
                      borderRadius: "999px",
                      padding: "0.1rem 0.55rem",
                      background: rmaCase.recommended_eligible ? "#dcfce7" : "#fef3c7",
                      color: rmaCase.recommended_eligible ? "#15803d" : "#92400e",
                    }}
                  >
                    {rmaCase.recommended_eligible ? "Layak diklaim" : "Tidak layak"}
                  </span>
                </div>
                {rmaCase.recommendation_note && (
                  <p
                    style={{
                      margin: "0.5rem 0 0",
                      fontSize: "0.8125rem",
                      color: "var(--text-secondary)",
                      wordBreak: "break-word",
                    }}
                  >
                    {rmaCase.recommendation_note}
                  </p>
                )}
                <p style={{ margin: "0.5rem 0 0", fontSize: "0.75rem", color: "var(--text-muted)" }}>
                  Masukan dari teknisi yang memeriksa unit. Keputusan kelayakan tetap ada pada
                  tim RMA.
                </p>
              </div>
            )}

            {/* Everything attached to the ticket, minus the invoice already
                shown above so it does not appear twice. */}
            {otherAttachments.length > 0 && (
              <div style={{ marginTop: "1.25rem" }}>
                <div style={{ fontSize: "0.8125rem", fontWeight: 600, marginBottom: "0.5rem" }}>
                  Lampiran Tiket ({otherAttachments.length})
                </div>
                <MediaGallery
                  items={otherAttachments.map((a, i) => {
                    const label = `${attachmentKindLabel(a.kind) ?? LAMPIRAN_LABEL[a.file_type] ?? "Lampiran"} ${i + 1}`;
                    return {
                      url: a.file_url,
                      fileType: a.file_type,
                      title: `${label} — ${rmaCase.rma_code}`,
                      meta: formatDateTime(a.created_at),
                      downloadName: `${rmaCase.rma_code} - ${label}`,
                    };
                  })}
                >
                  <ul style={{ display: "flex", flexWrap: "wrap", gap: "0.75rem", listStyle: "none", margin: 0, padding: 0 }}>
                    {otherAttachments.map((a, i) => {
                      const label = `${attachmentKindLabel(a.kind) ?? LAMPIRAN_LABEL[a.file_type] ?? "Lampiran"} ${i + 1}`;
                      return (
                        <li key={a.id} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "0.35rem", width: 104 }}>
                          <GalleryTrigger index={i} title={`Lihat ${label}`}>
                            <span
                              style={{
                                display: "flex",
                                width: 104,
                                height: 80,
                                alignItems: "center",
                                justifyContent: "center",
                                overflow: "hidden",
                                borderRadius: 8,
                                border: "1px solid var(--border)",
                                background: a.file_type === "image" ? "var(--muted)" : "#111",
                                color: "#fff",
                              }}
                            >
                              {a.file_type === "image" ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img src={a.file_url} alt={label} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                              ) : a.file_type === "video" ? (
                                <Film aria-hidden="true" size={26} />
                              ) : (
                                <FileText aria-hidden="true" size={26} />
                              )}
                            </span>
                          </GalleryTrigger>
                          <span style={{ fontSize: "0.72rem", textAlign: "center", lineHeight: 1.25 }}>{label}</span>
                          <a
                            href={downloadHref(a.file_url, `${rmaCase.rma_code} - ${label}`)}
                            download
                            style={{ fontSize: "0.72rem", display: "inline-flex", alignItems: "center", gap: 4, color: "var(--primary)" }}
                          >
                            <Download aria-hidden="true" size={12} /> Unduh
                          </a>
                        </li>
                      );
                    })}
                  </ul>
                </MediaGallery>
              </div>
            )}
          </div>

          <RmaStatusCard rmaCase={rmaCase} now={rmaNow} claimOpenedAt={rmaCase.ticket.created_at} />
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: "1.5rem" }}>
          {/* Sending the claim to the vendor, while the case is with them
              (lib/rma/vendor-send.ts). The desk's, like the actions below. */}
          {(session.role === "RMA" || isAdminRole(session.role)) && offersVendorSend(rmaCase.status) && (
            <VendorSendPanel
              rmaCaseId={rmaCase.id}
              vendorName={rmaCase.vendor_name}
              {...vendorContactChannels(rmaCase.vendor?.contact)}
            />
          )}
          {/* Processing a case is the desk's; others granted the page only read it. */}
          {(session.role === "RMA" || isAdminRole(session.role)) && <RmaActionPanel
            rmaCaseId={rmaCase.id}
            currentStatus={rmaCase.status}
            role={session.role}
            unitOwnership={rmaCase.unit_ownership}
            claimVendors={claimVendors}
            recordedStockTransferNumber={rmaCase.stock_transfer_number}
            stockDataFilledLater={switchedToStore || rmaCase.direct_entry}
            recordedInvoiceUrl={rmaCase.purchase_invoice_url}
            recorded={{
              vendor_id: rmaCase.vendor_id,
              vendor_name: rmaCase.vendor_name,
              vendor_rma_number: rmaCase.vendor_rma_number,
              shipping_tracking: rmaCase.shipping_tracking,
              customer_ticket_number: rmaCase.customer_ticket_number,
            }}
          />}
        </div>
      </div>
    </div>
  );
}
