"use client";

import { useMemo, useState, useTransition } from "react";
import toast from "react-hot-toast";
import type { RmaStatus, UnitOwnership, RmaHoldReason } from "@prisma/client";
import Modal from "@/components/ui/Modal";
import FileUpload from "@/components/ui/FileUpload";
import { transitionRmaAction } from "@/app/actions/rma";
import { vendorSendOpenKey } from "./VendorSendPanel";
import {
  RMA_HOLD_REASONS,
  RMA_HOLD_REASON_ORDER,
  holdReasonAsksTechnician,
} from "@/lib/rma/hold-reason";
import {
  canActOnRma,
  getAllowedTransitions,
  isTerminalRmaStatus,
  offersStockInvoice,
  stockInvoiceFileError,
  validateRmaTransition,
  type RmaTransition,
  type RmaTransitionField,
} from "@/lib/rma/state-machine";
import { Lock, ArrowRight } from "lucide-react";
import { uploadFailureMessage } from "@/lib/upload-limit";
import { VENDOR_LOCATION_INFO, type VendorLocation } from "@/lib/vendors";
import { isHandledActionError } from "@/lib/navigation-signal";

/**
 * Every button here is derived from lib/rma/state-machine.ts — the same module
 * the server validates against — so the panel can never offer a move the action
 * would refuse. Nothing about the transitions is written out a second time.
 */

const FIELD_INPUTS: Record<
  RmaTransitionField,
  { label: string; placeholder: string; multiline?: boolean }
> = {
  hold_reason: { label: "Alasan", placeholder: "Jelaskan apa yang kurang atau menghambat", multiline: true },
  // Rendered as a dropdown below, not as a text box — listed here only so the
  // record stays exhaustive over RmaTransitionField.
  hold_reason_code: { label: "Alasan Ditahan", placeholder: "" },
  ineligibility_reason: {
    label: "Alasan Tidak Layak",
    placeholder: "Alasan ini ditampilkan ke customer di halaman pelacakan",
    multiline: true,
  },
  stock_transfer_number: {
    label: "Nomor Pemindahan Stok",
    placeholder: "Nomor dokumen pemindahan gudang toko → gudang klaim",
  },
  vendor_name: { label: "Nama Vendor", placeholder: "Misal: Asus Service Center" },
  vendor_rma_number: { label: "Nomor Klaim Pemasok", placeholder: "Nomor klaim ke pemasok" },
  customer_ticket_number: {
    label: "Nomor Tiket User",
    placeholder: "Nomor dari pihak luar, boleh dikosongkan",
  },
  decision: { label: "Keputusan Vendor", placeholder: "" },
  replacement_sn: { label: "Serial Number Pengganti", placeholder: "SN unit pengganti" },
};

type ClaimVendorOption = { id: string; name: string; location: VendorLocation | null };
const TYPE_NEW_VENDOR = "__new__";

/**
 * The vendor a claim goes to: picked from the vendor list, or typed when it is
 * not on it yet. Picking sets both the id and the name, so the shared
 * validateRmaTransition sees a vendor either way.
 */
function ClaimVendorField({
  vendors,
  vendorId,
  vendorName,
  onChange,
}: {
  vendors: ClaimVendorOption[];
  vendorId: string;
  vendorName: string;
  onChange: (vendorId: string, vendorName: string) => void;
}) {
  // A vendor recorded by name only (typed, or no longer listed) opens as typed.
  const [typing, setTyping] = useState(
    vendors.length === 0 || (vendorName.trim() !== "" && !vendors.some((v) => v.id === vendorId)),
  );
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "0.375rem" }}>
      <label htmlFor="rma-vendor" style={{ fontSize: "0.875rem", fontWeight: 600 }}>
        Vendor Klaim <span style={{ color: "var(--accent)" }}>*</span>
      </label>
      {typing ? (
        <>
          <input
            id="rma-vendor"
            className="form-input"
            value={vendorName}
            onChange={(e) => onChange("", e.target.value)}
            placeholder={FIELD_INPUTS.vendor_name.placeholder}
            autoComplete="off"
          />
          <p style={{ fontSize: "0.75rem", color: "var(--text-muted)", margin: 0 }}>
            Vendor baru otomatis masuk Daftar Vendor sebagai vendor klaim. Bila namanya sudah ada (beda
            huruf besar/kecil pun), yang lama yang dipakai.
          </p>
          {vendors.length > 0 && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ alignSelf: "flex-start" }}
              onClick={() => {
                setTyping(false);
                onChange("", "");
              }}
            >
              Pilih dari daftar
            </button>
          )}
        </>
      ) : (
        <select
          id="rma-vendor"
          className="form-input"
          value={vendorId}
          onChange={(e) => {
            if (e.target.value === TYPE_NEW_VENDOR) {
              setTyping(true);
              onChange("", "");
              return;
            }
            const picked = vendors.find((v) => v.id === e.target.value);
            onChange(picked?.id ?? "", picked?.name ?? "");
          }}
        >
          <option value="">Pilih vendor klaim</option>
          {vendors.map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
              {v.location ? ` — ${VENDOR_LOCATION_INFO[v.location].code} (${VENDOR_LOCATION_INFO[v.location].label.toLowerCase()})` : ""}
            </option>
          ))}
          <option value={TYPE_NEW_VENDOR}>+ Vendor lain (ketik nama)</option>
        </select>
      )}
    </div>
  );
}

/** Fields that are useful on a transition without being required by it. */
/** Matches MAX_DAMAGE_PHOTOS in app/actions/rma.ts. */
const MAX_INELIGIBLE_PHOTOS = 5;

type OptionalField = "shipping_tracking" | "decision_notes" | "customer_ticket_number";

/**
 * Optional fields, by destination status and by where the unit came from.
 *
 * Submitting to a vendor differs between the two ownerships:
 *
 *   store_stock  the shop claims against its own supplier, so it records a
 *                supplier claim number (required, in the transition table) and
 *                a shipping tracking number.
 *   customer     there is no supplier claim. Whatever reference the outside
 *                party gave is recorded instead, and handover is evidenced by
 *                a photo of the receipt rather than a tracking number.
 */
function optionalFieldsFor(
  to: RmaStatus,
  unitOwnership: UnitOwnership,
): readonly OptionalField[] {
  if (to === "submitted_to_vendor") {
    return unitOwnership === "store_stock" ? ["shipping_tracking"] : ["customer_ticket_number"];
  }
  // The reference a customer's unit gets is often issued only once the vendor
  // has it, so it can be filled in here too.
  if (to === "in_vendor_process") {
    return unitOwnership === "customer" ? ["shipping_tracking", "customer_ticket_number"] : ["shipping_tracking"];
  }
  // "Vendor Memproses" may be skipped (owner, 2026-11-21), so a customer
  // unit's reference can still be filled in with the decision.
  if (to === "vendor_decided") {
    return unitOwnership === "customer" ? ["decision_notes", "customer_ticket_number"] : ["decision_notes"];
  }
  return [];
}

/**
 * The dialog's starting values. Sending a case to the vendor again — after a
 * hold and a re-verification — starts from what it was sent with the first
 * time, instead of an empty form (owner, 2026-11-06: nothing asked twice).
 */
function prefillFor(
  to: RmaStatus,
  recorded: Partial<Record<string, string | null>>,
  claimVendors: ClaimVendorOption[],
): Record<string, string> {
  if (to !== "submitted_to_vendor") return {};
  const out: Record<string, string> = {};
  for (const key of ["vendor_name", "vendor_rma_number", "shipping_tracking", "customer_ticket_number"]) {
    const value = recorded[key]?.trim();
    if (value) out[key] = value;
  }
  // The id only while that vendor can still be picked; otherwise the name
  // goes as typed, and the server matches it to the list again.
  if (recorded.vendor_id && claimVendors.some((v) => v.id === recorded.vendor_id)) {
    out.vendor_id = recorded.vendor_id;
  }
  return out;
}

const DECISION_OPTIONS = [
  { value: "repaired", label: "Diperbaiki" },
  { value: "replaced", label: "Diganti unit baru" },
  { value: "refund", label: "Dana dikembalikan" },
  { value: "rejected", label: "Ditolak vendor" },
];

export default function RmaActionPanel({
  rmaCaseId,
  currentStatus,
  role,
  unitOwnership,
  claimVendors = [],
  recordedStockTransferNumber = null,
  stockDataFilledLater = false,
  recordedInvoiceUrl = null,
  recorded = {},
}: {
  rmaCaseId: string;
  currentStatus: RmaStatus;
  role: string;
  /** Drives the store-stock transfer-number requirement. The server checks it
   *  too; this only lets the dialog ask before a round trip. */
  unitOwnership: UnitOwnership;
  /** Active claim vendors from the vendor list. A name typed instead joins the
   *  list on the server, matched to an existing vendor case-insensitively. */
  claimVendors?: ClaimVendorOption[];
  /** The stock transfer number already on the case; when set it is not asked again. */
  recordedStockTransferNumber?: string | null;
  /** Switched to Klaim Toko by RMA: the transfer number is filled from the case page, so it is not asked here. */
  stockDataFilledLater?: boolean;
  /** The purchase invoice already on the case; a store-stock case without one
   *  asks the desk for it on the way to verified. */
  recordedInvoiceUrl?: string | null;
  /** What the case already holds from an earlier step. Asked once: a recorded
   *  optional field is shown instead of asked, and a case sent to the vendor
   *  again (after a hold and a re-verification) starts from what it was sent with. */
  recorded?: Partial<Record<"vendor_id" | "vendor_name" | "vendor_rma_number" | "shipping_tracking" | "customer_ticket_number", string | null>>;
}) {
  const [isPending, startTransition] = useTransition();
  const [active, setActive] = useState<RmaTransition | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  // Turning a claim down is the one desk decision the customer sees, so it
  // carries the same evidence burden the technician does at handover.
  const [photos, setPhotos] = useState<File[]>([]);
  // A store-stock unit's supplier invoice, which the desk attaches (owner, 2026-11-14).
  const [invoiceFiles, setInvoiceFiles] = useState<File[]>([]);

  // Status AND role both gate the buttons, matching the server's own checks.
  const allowed = useMemo(
    () => (canActOnRma(role) ? getAllowedTransitions(currentStatus) : []),
    [currentStatus, role]
  );

  const close = () => {
    setActive(null);
    setValues({});
    setPhotos([]);
    setInvoiceFiles([]);
  };

  const setValue = (key: string, value: string) =>
    setValues((prev) => ({ ...prev, [key]: value }));

  const submit = () => {
    if (!active) return;

    // Validate with the very same function the server uses, so the dialog can
    // name the missing field before a round trip.
    const check = validateRmaTransition({
      role,
      from: currentStatus,
      to: active.to,
      input: values,
      unitOwnership,
      recordedStockTransferNumber,
    });
    if (!check.ok) {
      toast.error(check.error);
      return;
    }

    // Same rules and the same wording as the server, so nobody is told two
    // different things about one requirement.
    const invoiceOffered = offersStockInvoice({ unitOwnership, to: active.to, recordedInvoiceUrl });
    if (invoiceOffered) {
      const invoiceError = stockInvoiceFileError(invoiceFiles.filter((f) => f.size > 0));
      if (invoiceError) {
        toast.error(invoiceError);
        return;
      }
    }
    if (active.to === "ineligible") {
      const valid = photos.filter((f) => f.size > 0);
      if (valid.length === 0) {
        toast.error("Minimal satu foto bukti wajib dilampirkan saat menolak klaim.");
        return;
      }
      if (valid.length > MAX_INELIGIBLE_PHOTOS) {
        toast.error(`Maksimal ${MAX_INELIGIBLE_PHOTOS} foto.`);
        return;
      }
      const bad = valid.find((f) => !f.type.startsWith("image/"));
      if (bad) {
        toast.error(`Foto harus berupa gambar. "${bad.name}" bukan gambar.`);
        return;
      }
    }

    startTransition(async () => {
      const fd = new FormData();
      fd.append("rmaCaseId", rmaCaseId);
      fd.append("toStatus", active.to);
      for (const [key, value] of Object.entries(values)) {
        if (value.trim()) fd.append(key, value.trim());
      }
      // One picker, two meanings, so the field name has to say which. Sending
      // receipts as `damage_files` would have filed proof of handover as proof
      // of damage, and the server rejects damage photos outside `ineligible`.
      const photoField = active.to === "submitted_to_vendor" ? "receipt_files" : "damage_files";
      photos.filter((f) => f.size > 0).forEach((f) => fd.append(photoField, f));
      if (invoiceOffered) invoiceFiles.filter((f) => f.size > 0).forEach((f) => fd.append("stock_invoice_files", f));

      let result: Awaited<ReturnType<typeof transitionRmaAction>>;
      try {
        result = await transitionRmaAction(fd);
      } catch (err) {
        // Next moving the page (e.g. the login ran out) is not a failure.
        if (isHandledActionError(err)) return;
        console.error("[rma transition] send failed:", err);
        toast.error(uploadFailureMessage(err));
        return;
      }
      if ("error" in result && result.error) {
        toast.error(result.error);
        return;
      }
      toast.success(`Status diperbarui: ${active.label}`);
      // The claim goes out next: "Kirim ke Vendor" opens on its own once the
      // page shows the new stage (VendorSendPanel).
      if (active.to === "submitted_to_vendor") {
        try {
          sessionStorage.setItem(vendorSendOpenKey(rmaCaseId), "1");
        } catch {
          // Storage off: the desk opens it by hand.
        }
      }
      close();
    });
  };

  if (!canActOnRma(role)) {
    return (
      <div className="card">
        <p style={{ display: "flex", alignItems: "center", gap: "0.5rem", fontSize: "0.875rem", color: "var(--text-muted)", margin: 0 }}>
          <Lock size={16} />
          Hanya tim RMA dan Administrator yang dapat mengubah status case ini.
        </p>
      </div>
    );
  }

  if (isTerminalRmaStatus(currentStatus)) {
    return (
      <div className="card">
        <h3 style={{ margin: "0 0 0.5rem" }}>Aksi</h3>
        <p style={{ fontSize: "0.875rem", color: "var(--text-muted)", margin: 0 }}>
          Case sudah {currentStatus === "closed" ? "ditutup" : "dibatalkan"} dan tidak dapat diubah lagi.
        </p>
      </div>
    );
  }

  const requiredFields: RmaTransitionField[] = active
    ? [
        ...active.requires,
        ...(active.to === "vendor_decided" && values.decision === "replaced"
          ? (["replacement_sn"] as RmaTransitionField[])
          : []),
        // Mirrors validateRmaTransition: a named reason speaks for itself,
        // "Lainnya" has to be written down.
        ...(active.to === "on_hold" && values.hold_reason_code === "other"
          ? (["hold_reason"] as RmaTransitionField[])
          : []),
        ...(unitOwnership === "store_stock" &&
        !stockDataFilledLater &&
        (active.to === "verified" || active.to === "in_vendor_process") &&
        !recordedStockTransferNumber?.trim()
          ? (["stock_transfer_number"] as RmaTransitionField[])
          : []),
        ...(unitOwnership === "store_stock" && active.to === "submitted_to_vendor"
          ? (["vendor_rma_number"] as RmaTransitionField[])
          : []),
      ]
    : [];

  // On the way to the vendor the fields are filled from the case and stay
  // editable; on the later step a field already recorded is only shown.
  const optionalAll: readonly OptionalField[] = active ? optionalFieldsFor(active.to, unitOwnership) : [];
  const recordedValue = (f: OptionalField) => (f === "decision_notes" ? null : recorded[f]?.trim() || null);
  const alreadyRecorded = (f: OptionalField) => active?.to !== "submitted_to_vendor" && recordedValue(f) !== null;
  const optionalFields = optionalAll.filter((f) => !alreadyRecorded(f));
  const recordedShown = optionalAll.filter(alreadyRecorded);

  return (
    <div className="card">
      <h3 style={{ margin: "0 0 0.35rem" }}>Aksi</h3>
      <p style={{ fontSize: "0.75rem", color: "var(--text-muted)", margin: "0 0 1rem" }}>
        Hanya perpindahan status yang sah untuk kondisi saat ini yang ditampilkan.
      </p>

      <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
        {allowed.map((transition) => (
          <button
            key={transition.to}
            type="button"
            onClick={() => {
              setActive(transition);
              setValues(prefillFor(transition.to, recorded, claimVendors));
            }}
            disabled={isPending}
            className="rma-action-btn"
          >
            <span style={{ display: "flex", flexDirection: "column", gap: "0.15rem", minWidth: 0 }}>
              <span style={{ fontSize: "0.875rem", fontWeight: 600 }}>{transition.label}</span>
              <span style={{ fontSize: "0.75rem", color: "var(--text-muted)", whiteSpace: "normal" }}>
                {transition.description}
              </span>
            </span>
            <ArrowRight size={16} style={{ flexShrink: 0, color: "var(--text-muted)", marginTop: "0.15rem" }} />
          </button>
        ))}
      </div>

      <Modal open={active !== null} onClose={close} title={active?.label ?? ""} maxWidth="560px">
        {active && (
          <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
            <p style={{ background: "var(--cream)", borderRadius: "var(--radius-md)", padding: "0.75rem 1rem", fontSize: "0.875rem", color: "var(--text-secondary)", margin: 0 }}>
              {active.description}
            </p>

            {unitOwnership === "store_stock" &&
              (active.to === "verified" || active.to === "in_vendor_process") &&
              recordedStockTransferNumber?.trim() && (
                <p style={{ fontSize: "0.875rem", margin: 0 }}>
                  Nomor Pemindahan Stok: <strong>{recordedStockTransferNumber}</strong>{" "}
                  <span style={{ color: "var(--text-muted)" }}>(sudah tercatat)</span>
                </p>
              )}

            {unitOwnership === "store_stock" &&
              (active.to === "verified" || active.to === "in_vendor_process") &&
              recordedInvoiceUrl && (
                <p style={{ fontSize: "0.875rem", margin: 0 }}>
                  Nota pembelian: <strong>sudah diunggah</strong>{" "}
                  <span style={{ color: "var(--text-muted)" }}>(lihat di lampiran case)</span>
                </p>
              )}

            {offersStockInvoice({ unitOwnership, to: active.to, recordedInvoiceUrl }) && (
              <div style={{ display: "flex", flexDirection: "column", gap: "0.375rem" }}>
                <label style={{ fontSize: "0.875rem", fontWeight: 600 }}>
                  Nota Pembelian (dari supplier){" "}
                  <span style={{ fontWeight: 400, color: "var(--text-muted)" }}>(opsional)</span>
                </label>
                <p style={{ fontSize: "0.8125rem", color: "var(--text-muted)", margin: 0 }}>
                  Unggah bila supplier memintanya, satu file foto atau PDF. Boleh dikosongkan.
                </p>
                <FileUpload onChange={setInvoiceFiles} accept="image/*,image/heic,image/heif,application/pdf" maxFiles={1} />
              </div>
            )}

            {recordedShown.map((f) => (
              <p key={f} style={{ fontSize: "0.875rem", margin: 0 }}>
                {f === "shipping_tracking" ? "Resi Pengiriman" : "Nomor Tiket User"}: <strong>{recordedValue(f)}</strong>{" "}
                <span style={{ color: "var(--text-muted)" }}>(sudah tercatat)</span>
              </p>
            ))}

            {requiredFields.map((field) =>
              field === "hold_reason_code" ? (
                <div key={field} style={{ display: "flex", flexDirection: "column", gap: "0.375rem" }}>
                  <label htmlFor={`rma-${field}`} style={{ fontSize: "0.875rem", fontWeight: 600 }}>
                    {FIELD_INPUTS[field].label} <span style={{ color: "var(--accent)" }}>*</span>
                  </label>
                  <select
                    id={`rma-${field}`}
                    className="form-input"
                    value={values[field] ?? ""}
                    onChange={(e) => setValue(field, e.target.value)}
                  >
                    <option value="">Pilih alasan</option>
                    {RMA_HOLD_REASON_ORDER.map((code) => (
                      <option key={code} value={code}>
                        {RMA_HOLD_REASONS[code].label}
                      </option>
                    ))}
                  </select>
                  {values[field] && (
                    <p style={{ fontSize: "0.8125rem", color: "var(--text-muted)", margin: 0 }}>
                      {holdReasonAsksTechnician(values[field] as RmaHoldReason)
                        ? `Teknisi akan diminta mengirim ${RMA_HOLD_REASONS[values[field] as RmaHoldReason].asksTechnicianFor}, lewat panel di halaman tiketnya.`
                        : "Administrator akan diberi tahu. Tidak ada permintaan otomatis ke teknisi."}
                    </p>
                  )}
                </div>
              ) : field === "vendor_name" ? (
                <ClaimVendorField
                  key={field}
                  vendors={claimVendors}
                  vendorId={values.vendor_id ?? ""}
                  vendorName={values.vendor_name ?? ""}
                  onChange={(vendor_id, vendor_name) => setValues((prev) => ({ ...prev, vendor_id, vendor_name }))}
                />
              ) : field === "decision" ? (
                <div key={field} style={{ display: "flex", flexDirection: "column", gap: "0.375rem" }}>
                  <label htmlFor={`rma-${field}`} style={{ fontSize: "0.875rem", fontWeight: 600 }}>
                    {FIELD_INPUTS[field].label} <span style={{ color: "var(--accent)" }}>*</span>
                  </label>
                  <select
                    id={`rma-${field}`}
                    className="form-input"
                    value={values[field] ?? ""}
                    onChange={(e) => setValue(field, e.target.value)}
                  >
                    <option value="">Pilih keputusan</option>
                    {DECISION_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div key={field} style={{ display: "flex", flexDirection: "column", gap: "0.375rem" }}>
                  <label htmlFor={`rma-${field}`} style={{ fontSize: "0.875rem", fontWeight: 600 }}>
                    {FIELD_INPUTS[field].label} <span style={{ color: "var(--accent)" }}>*</span>
                  </label>
                  {FIELD_INPUTS[field].multiline ? (
                    <textarea
                      id={`rma-${field}`}
                      className="form-input"
                      rows={3}
                      value={values[field] ?? ""}
                      onChange={(e) => setValue(field, e.target.value)}
                      placeholder={FIELD_INPUTS[field].placeholder}
                    />
                  ) : (
                    <input
                      id={`rma-${field}`}
                      className="form-input"
                      value={values[field] ?? ""}
                      onChange={(e) => setValue(field, e.target.value)}
                      placeholder={FIELD_INPUTS[field].placeholder}
                      autoComplete="off"
                    />
                  )}
                </div>
              )
            )}

            {active.to === "ineligible" && (
              <div style={{ display: "flex", flexDirection: "column", gap: "0.375rem" }}>
                <label style={{ fontSize: "0.875rem", fontWeight: 600 }}>
                  Foto Bukti <span style={{ color: "var(--accent-brand)" }}>*</span>
                </label>
                <p style={{ fontSize: "0.8125rem", color: "var(--text-muted)", margin: 0 }}>
                  1–{MAX_INELIGIBLE_PHOTOS} foto, gambar saja. Klaim customer ditolak, jadi
                  keputusannya harus bisa ditunjukkan kalau ditanya.
                </p>
                <FileUpload
                  onChange={setPhotos}
                  accept="image/*,image/heic,image/heif"
                  maxFiles={MAX_INELIGIBLE_PHOTOS}
                />
              </div>
            )}

            {active.to === "submitted_to_vendor" && unitOwnership === "customer" && (
              <div style={{ display: "flex", flexDirection: "column", gap: "0.375rem" }}>
                <label style={{ fontSize: "0.875rem", fontWeight: 600 }}>
                  Foto Tanda Terima{" "}
                  <span style={{ fontWeight: 400, color: "var(--text-muted)" }}>(opsional)</span>
                </label>
                <p style={{ fontSize: "0.8125rem", color: "var(--text-muted)", margin: 0 }}>
                  Sampai {MAX_INELIGIBLE_PHOTOS} foto, gambar saja. Unit milik customer, jadi
                  bukti serah terimanya foto tanda terima, bukan nomor resi.
                </p>
                <FileUpload
                  onChange={setPhotos}
                  accept="image/*,image/heic,image/heif"
                  maxFiles={MAX_INELIGIBLE_PHOTOS}
                />
              </div>
            )}

            {optionalFields.includes("shipping_tracking") && (
              <div style={{ display: "flex", flexDirection: "column", gap: "0.375rem" }}>
                <label htmlFor="rma-tracking" style={{ fontSize: "0.875rem", fontWeight: 600 }}>
                  Resi Pengiriman <span style={{ fontWeight: 400, color: "var(--text-muted)" }}>(opsional)</span>
                </label>
                <input
                  id="rma-tracking"
                  className="form-input"
                  value={values.shipping_tracking ?? ""}
                  onChange={(e) => setValue("shipping_tracking", e.target.value)}
                  placeholder="Nomor resi"
                />
              </div>
            )}

            {optionalFields.includes("customer_ticket_number") && (
              <div style={{ display: "flex", flexDirection: "column", gap: "0.375rem" }}>
                <label htmlFor="rma-customer-ticket" style={{ fontSize: "0.875rem", fontWeight: 600 }}>
                  Nomor Tiket User{" "}
                  <span style={{ fontWeight: 400, color: "var(--text-muted)" }}>(opsional)</span>
                </label>
                <input
                  id="rma-customer-ticket"
                  className="form-input"
                  value={values.customer_ticket_number ?? ""}
                  onChange={(e) => setValue("customer_ticket_number", e.target.value)}
                  placeholder="Boleh dikosongkan kalau belum keluar"
                />
              </div>
            )}

            {optionalFields.includes("decision_notes") && (
              <div style={{ display: "flex", flexDirection: "column", gap: "0.375rem" }}>
                <label htmlFor="rma-decision-notes" style={{ fontSize: "0.875rem", fontWeight: 600 }}>
                  Catatan Keputusan <span style={{ fontWeight: 400, color: "var(--text-muted)" }}>(opsional)</span>
                </label>
                <textarea
                  id="rma-decision-notes"
                  className="form-input"
                  rows={2}
                  value={values.decision_notes ?? ""}
                  onChange={(e) => setValue("decision_notes", e.target.value)}
                  placeholder="Keterangan tambahan dari vendor"
                />
              </div>
            )}

            <div style={{ display: "flex", flexDirection: "column", gap: "0.375rem" }}>
              <label htmlFor="rma-note" style={{ fontSize: "0.875rem", fontWeight: 600 }}>
                Catatan Internal <span style={{ fontWeight: 400, color: "var(--text-muted)" }}>(opsional)</span>
              </label>
              <input
                id="rma-note"
                className="form-input"
                value={values.note ?? ""}
                onChange={(e) => setValue("note", e.target.value)}
                placeholder="Tercatat pada riwayat RMA"
              />
            </div>

            <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.5rem" }}>
              <button type="button" className="btn btn-ghost" onClick={close} disabled={isPending}>
                Batal
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={submit}
                disabled={isPending}
              >
                {isPending ? "Menyimpan..." : active.label}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
