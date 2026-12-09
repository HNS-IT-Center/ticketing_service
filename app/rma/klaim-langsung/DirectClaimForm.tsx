"use client";

import { useId, useRef, useState, useTransition, type FormEvent } from "react";
import Link from "next/link";
import toast from "react-hot-toast";
import { CheckCircle2, Loader2 } from "lucide-react";
import { createDirectClaimAction } from "@/app/actions/rma-direct-claim";
import UnitField, { type PickedUnit } from "@/components/catalog/UnitField";
import { FormField } from "@/components/app/FormField";
import FileUpload from "@/components/ui/FileUpload";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { MAX_UNIT_PHOTOS } from "@/lib/attachment-kind";
import { RMA_DECISION_LABELS } from "@/lib/rma/decision";
import { RMA_HOLD_REASONS, RMA_HOLD_REASON_ORDER } from "@/lib/rma/hold-reason";
import {
  DIRECT_CLAIM_DEVICES,
  DIRECT_CLAIM_STAGES,
  EARLIEST_CLAIM_DAY,
  stageIsAtVendor,
  type DirectClaimStage,
} from "@/lib/rma/direct-claim";
import { rmaStatusDisplay } from "@/lib/status-display";
import { isHandledActionError } from "@/lib/navigation-signal";
import { cn } from "@/lib/utils";

type Ownership = "customer" | "store_stock";
type Saved = { rmaCaseId: string; rmaCode: string; ticketCode: string };

async function uploadTemp(files: File[]): Promise<string[] | null> {
  const fd = new FormData();
  files.forEach((f) => fd.append("files", f));
  try {
    const res = await fetch("/api/upload-temp", { method: "POST", body: fd });
    const json = (await res.json()) as { uploaded?: { url: string }[]; error?: string };
    if (json.error) {
      toast.error(`Upload gagal: ${json.error}`);
      return null;
    }
    return (json.uploaded ?? []).map((u) => u.url);
  } catch {
    toast.error("Upload gagal. Coba lagi.");
    return null;
  }
}

function Section({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">{children}</CardContent>
    </Card>
  );
}

/**
 * The klaim langsung form. Stage, ownership, store and the claim date stay
 * after a save, so a row of old claims is entered one after another without
 * picking them again; everything else starts empty for the next claim.
 */
export default function DirectClaimForm({
  stores,
  unknownStoreName,
  vendorNames,
  mayBackdate,
  today,
  catalogEnabled,
}: {
  stores: { id: string; name: string }[];
  unknownStoreName: string | null;
  vendorNames: string[];
  mayBackdate: boolean;
  /** Today in WIB, "YYYY-MM-DD", from the server: the latest date the inputs accept. */
  today: string;
  catalogEnabled: boolean;
}) {
  const uid = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [round, setRound] = useState(0);

  // Kept between claims.
  const [stage, setStage] = useState<DirectClaimStage>("in_vendor_process");
  const [ownership, setOwnership] = useState<Ownership>("store_stock");
  const [storeId, setStoreId] = useState("");
  // Reset per claim.
  const [unit, setUnit] = useState<PickedUnit | null>(null);
  const [deviceName, setDeviceName] = useState("");
  const [decision, setDecision] = useState("");
  const [photos, setPhotos] = useState<File[]>([]);
  const [photoUrls, setPhotoUrls] = useState<string[]>([]);
  const [invoice, setInvoice] = useState<File[]>([]);
  const [invoiceUrls, setInvoiceUrls] = useState<string[]>([]);
  const [uploading, setUploading] = useState(0);

  const atVendor = stageIsAtVendor(stage);
  const store = ownership === "store_stock";

  const onUpload = (setFiles: (f: File[]) => void, setUrls: (u: string[]) => void) => async (picked: File[]) => {
    setFiles(picked);
    if (picked.length === 0) return setUrls([]);
    setUploading((n) => n + 1);
    const urls = await uploadTemp(picked);
    if (urls) setUrls(urls);
    setUploading((n) => n - 1);
  };

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    if (!unit && !deviceName.trim()) {
      setError("Nama barang wajib diisi.");
      return;
    }
    if (stage === "vendor_decided" && !decision) {
      setError("Pilih keputusan vendor.");
      return;
    }
    const fd = new FormData(e.currentTarget);
    fd.set("stage", stage);
    fd.set("unit_ownership", ownership);
    fd.set("store_location_id", storeId);
    fd.set("device_name", unit?.name ?? deviceName);
    if (unit) fd.set("device_catalog_item_id", String(unit.id));
    photoUrls.forEach((u) => fd.append("unit_photo_urls", u));
    invoiceUrls.forEach((u) => fd.append("invoice_urls", u));
    startTransition(async () => {
      try {
        const res = await createDirectClaimAction(fd);
        if ("error" in res && res.error) {
          setError(res.error);
          return;
        }
        if (!("success" in res)) return;
        toast.success(`${res.rmaCode} tersimpan.`);
        setSaved({ rmaCaseId: res.rmaCaseId, rmaCode: res.rmaCode, ticketCode: res.ticketCode });
        // Ready for the next claim.
        setUnit(null);
        setDeviceName("");
        setDecision("");
        setPhotos([]);
        setPhotoUrls([]);
        setInvoice([]);
        setInvoiceUrls([]);
        setRound((r) => r + 1);
        window.scrollTo({ top: 0, behavior: "smooth" });
      } catch (err) {
        if (isHandledActionError(err)) return;
        setError("Gagal menyimpan klaim. Coba lagi.");
      }
    });
  };

  const id = (name: string) => `${uid}-${name}`;

  return (
    <form ref={formRef} onSubmit={submit} className="flex flex-col gap-6" noValidate>
      {saved && (
        <Alert variant="success">
          <CheckCircle2 aria-hidden="true" />
          <AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>
              <strong>{saved.rmaCode}</strong> (tiket {saved.ticketCode}) tersimpan. Form siap untuk klaim berikutnya.
            </span>
            <Link href={`/rma/cases/${saved.rmaCaseId}`} className="font-medium underline underline-offset-2">
              Buka case
            </Link>
          </AlertDescription>
        </Alert>
      )}

      <Section title="Klaim" description="Tahap, kepemilikan, dan toko tetap terpilih setelah disimpan, untuk input berikutnya.">
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <FormField label="Tahap saat ini" htmlFor={id("stage")} required>
            <NativeSelect id={id("stage")} value={stage} onChange={(e) => setStage(e.target.value as DirectClaimStage)}>
              {DIRECT_CLAIM_STAGES.map((s) => (
                <option key={s} value={s}>
                  {rmaStatusDisplay(s).label}
                </option>
              ))}
            </NativeSelect>
          </FormField>
          <FormField label="Toko asal" htmlFor={id("store")} help={unknownStoreName ? `Tidak diketahui → dicatat di ${unknownStoreName}.` : undefined}>
            <NativeSelect id={id("store")} value={storeId} onChange={(e) => setStoreId(e.target.value)}>
              <option value="">Tidak diketahui{unknownStoreName ? ` (${unknownStoreName})` : ""}</option>
              {stores.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </NativeSelect>
          </FormField>
        </div>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-medium">
            Kepemilikan unit <span className="text-destructive" aria-hidden="true">*</span>
          </legend>
          <div className="grid grid-cols-2 gap-2 sm:max-w-md">
            {(
              [
                ["store_stock", "Klaim Toko", "Stok toko"],
                ["customer", "Klaim User", "Unit milik customer"],
              ] as const
            ).map(([value, label, hint]) => (
              <button
                key={value}
                type="button"
                aria-pressed={ownership === value}
                onClick={() => setOwnership(value)}
                className={cn(
                  "flex min-h-11 flex-col items-start rounded-lg border px-3 py-2 text-left text-sm transition-colors",
                  ownership === value ? "border-primary bg-primary/10 text-foreground" : "border-input bg-card hover:bg-muted",
                )}
              >
                <span className="font-medium">{label}</span>
                <span className="text-xs text-muted-foreground">{hint}</span>
              </button>
            ))}
          </div>
        </fieldset>
        <FormField label="Kode klaim lama" htmlFor={id("legacy")} hint="(opsional)" help="Nomor di catatan lama, mis. ITR-2606003. Bisa dicari di Tiket Klaim.">
          <Input id={id("legacy")} key={`legacy-${round}`} name="legacy_claim_code" maxLength={191} placeholder="ITR-2606003" />
        </FormField>
      </Section>

      <Section
        title="Tanggal"
        description={
          mayBackdate
            ? "Isi sesuai catatan lama. Yang tidak diketahui biarkan kosong — jangan dikira-kira."
            : "Semua tanggal tercatat hari ini. Mengisi tanggal lampau perlu izin \"Isi tanggal mundur\" di Role & Izin."
        }
      >
        {mayBackdate && (
          <div className="grid items-start gap-4 sm:grid-cols-3">
            <FormField label="Tanggal klaim masuk" htmlFor={id("claim-date")} help="Kosong = hari ini.">
              <Input id={id("claim-date")} name="claim_date" type="date" min={EARLIEST_CLAIM_DAY} max={today} defaultValue={today} />
            </FormField>
            {atVendor && (
              <FormField label="Tanggal kirim ke vendor" htmlFor={id("submitted-date")} hint="(opsional)">
                <Input id={id("submitted-date")} key={`sub-${round}`} name="submitted_date" type="date" min={EARLIEST_CLAIM_DAY} max={today} />
              </FormField>
            )}
            {stage === "vendor_decided" && (
              <FormField label="Tanggal keputusan vendor" htmlFor={id("decided-date")} hint="(opsional)">
                <Input id={id("decided-date")} key={`dec-${round}`} name="decided_date" type="date" min={EARLIEST_CLAIM_DAY} max={today} />
              </FormField>
            )}
          </div>
        )}
      </Section>

      <Section title="Unit">
        <UnitField
          key={`unit-${round}`}
          catalogEnabled={catalogEnabled}
          unit={unit}
          onUnitChange={setUnit}
          name={deviceName}
          onNameChange={setDeviceName}
          label="Nama barang"
          optional={false}
          placeholder="Misal: MONITOR GIGABYTE GS27FA"
        />
        <div className="grid items-start gap-4 sm:grid-cols-2" key={`unit-fields-${round}`}>
          <FormField label="Jenis perangkat" htmlFor={id("device-type")}>
            <NativeSelect id={id("device-type")} name="device_type" defaultValue="Other_Device">
              {DIRECT_CLAIM_DEVICES.map((d) => (
                <option key={d.value} value={d.value}>
                  {d.label}
                </option>
              ))}
            </NativeSelect>
          </FormField>
          <FormField label="Serial number" htmlFor={id("sn")} hint="(opsional)">
            <Input id={id("sn")} name="device_sn" maxLength={191} placeholder="Atau tulis: TIDAK ADA SN" />
          </FormField>
          <FormField label="Kelengkapan" htmlFor={id("accessories")} hint="(opsional)">
            <Input id={id("accessories")} name="accessories" placeholder="BOX, UNIT ONLY, …" />
          </FormField>
          <FormField label="Kondisi fisik" htmlFor={id("condition")} hint="(opsional)">
            <Input id={id("condition")} name="physical_condition" placeholder="Lecet, penyok, mulus…" />
          </FormField>
          <FormField label="Keterangan kerusakan" htmlFor={id("fault")} hint="(opsional)" className="sm:col-span-2">
            <Textarea id={id("fault")} name="fault_description" rows={3} maxLength={2000} />
          </FormField>
        </div>
      </Section>

      <Section title={store ? "Data stok" : "Customer"} description="Opsional — bisa dilengkapi nanti dari halaman case.">
        <div className="grid items-start gap-4 sm:grid-cols-2" key={`owner-${round}-${ownership}`}>
          {store ? (
            <>
              <FormField label="Asal stok" htmlFor={id("origin")}>
                <Input id={id("origin")} name="stock_origin" maxLength={500} placeholder="Mis. Stok Gateway" />
              </FormField>
              <FormField label="Nomor pemindahan stok" htmlFor={id("transfer")}>
                <Input id={id("transfer")} name="stock_transfer_number" maxLength={191} placeholder="IT.2026.09.00792" />
              </FormField>
            </>
          ) : (
            <>
              <FormField label="Nama customer" htmlFor={id("cust-name")}>
                <Input id={id("cust-name")} name="customer_name" maxLength={191} />
              </FormField>
              <FormField label="Nomor HP" htmlFor={id("cust-phone")}>
                <Input id={id("cust-phone")} name="customer_phone" inputMode="tel" maxLength={20} placeholder="0812…" />
              </FormField>
            </>
          )}
        </div>
      </Section>

      {stage === "on_hold" && (
        <Section title="Ditahan">
          <div className="grid items-start gap-4 sm:grid-cols-2" key={`hold-${round}`}>
            <FormField label="Kategori alasan" htmlFor={id("hold-code")}>
              <NativeSelect id={id("hold-code")} name="hold_reason_code" defaultValue="other">
                {RMA_HOLD_REASON_ORDER.map((c) => (
                  <option key={c} value={c}>
                    {RMA_HOLD_REASONS[c].label}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            <FormField label="Alasan" htmlFor={id("hold-reason")} hint="(opsional)">
              <Input id={id("hold-reason")} name="hold_reason" placeholder="Mis. tidak bisa klaim, eskalasi purchasing" />
            </FormField>
          </div>
        </Section>
      )}

      {atVendor && (
        <Section title="Vendor" description="Opsional — bisa dilengkapi nanti dari halaman case.">
          <div className="grid items-start gap-4 sm:grid-cols-2" key={`vendor-${round}-${ownership}`}>
            <FormField label="Vendor" htmlFor={id("vendor")} help="Pilih dari saran agar satu vendor tidak tercatat dua kali. Nama baru masuk Daftar Vendor.">
              <Input id={id("vendor")} name="vendor_name" list={id("vendor-list")} maxLength={191} autoComplete="off" />
              <datalist id={id("vendor-list")}>
                {vendorNames.map((n) => (
                  <option key={n} value={n} />
                ))}
              </datalist>
            </FormField>
            {store ? (
              <FormField label="Nomor klaim pemasok" htmlFor={id("vendor-rma")}>
                <Input id={id("vendor-rma")} name="vendor_rma_number" maxLength={191} placeholder="VCL.2026.01.00004" />
              </FormField>
            ) : (
              <FormField label="Nomor tiket user" htmlFor={id("cust-ticket")}>
                <Input id={id("cust-ticket")} name="customer_ticket_number" maxLength={191} />
              </FormField>
            )}
            <FormField label="Nomor resi" htmlFor={id("tracking")}>
              <Input id={id("tracking")} name="shipping_tracking" maxLength={191} />
            </FormField>
          </div>
          {stage === "vendor_decided" && (
            <div className="grid items-start gap-4 sm:grid-cols-2" key={`decision-${round}`}>
              <FormField label="Keputusan vendor" htmlFor={id("decision")} required>
                <NativeSelect id={id("decision")} name="decision" value={decision} onChange={(e) => setDecision(e.target.value)}>
                  <option value="">Pilih…</option>
                  {Object.entries(RMA_DECISION_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </NativeSelect>
              </FormField>
              {decision === "replaced" && (
                <FormField label="SN unit pengganti" htmlFor={id("replacement")} hint="(opsional)">
                  <Input id={id("replacement")} name="replacement_sn" maxLength={191} />
                </FormField>
              )}
              <FormField label="Catatan keputusan" htmlFor={id("decision-notes")} hint="(opsional)" className="sm:col-span-2">
                <Input id={id("decision-notes")} name="decision_notes" />
              </FormField>
            </div>
          )}
        </Section>
      )}

      <Section title="Keterangan & lampiran" description="Opsional.">
        <FormField label="Keterangan terakhir" htmlFor={id("note")} help="Tampil sebagai Keterangan di halaman case, mis. info terakhir dari vendor.">
          <Textarea id={id("note")} key={`note-${round}`} name="desk_note" rows={3} maxLength={2000} />
        </FormField>
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-2">
            <span className="text-sm font-medium">Foto / video unit</span>
            <FileUpload value={photos} onChange={onUpload(setPhotos, setPhotoUrls)} maxFiles={MAX_UNIT_PHOTOS} accept="image/*,video/*,image/heic,image/heif,video/quicktime" />
          </div>
          <div className="flex flex-col gap-2">
            <span className="text-sm font-medium">Nota / invoice</span>
            <FileUpload value={invoice} onChange={onUpload(setInvoice, setInvoiceUrls)} maxFiles={3} accept="image/*,.pdf,image/heic,image/heif" />
          </div>
        </div>
      </Section>

      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap items-center justify-end gap-3">
        {uploading > 0 && <span className="text-sm text-muted-foreground">Menunggu upload selesai…</span>}
        <Button type="submit" disabled={pending || uploading > 0} className="min-w-40">
          {pending && <Loader2 aria-hidden="true" className="animate-spin" />} Simpan klaim
        </Button>
      </div>
    </form>
  );
}
