"use client";

import { useId, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import toast from "react-hot-toast";
import { ClipboardPen, Loader2 } from "lucide-react";
import { updateDirectClaimAction } from "@/app/actions/rma-direct-claim";
import { FormField } from "@/components/app/FormField";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { EARLIEST_CLAIM_DAY } from "@/lib/rma/direct-claim";
import { isHandledActionError } from "@/lib/navigation-signal";

export type DirectClaimValues = {
  customer_name: string;
  customer_phone: string;
  device_sn: string;
  stock_origin: string;
  stock_transfer_number: string;
  vendor_name: string;
  vendor_rma_number: string;
  customer_ticket_number: string;
  shipping_tracking: string;
  legacy_claim_code: string;
  claim_date: string;
  submitted_date: string;
  decided_date: string;
};

/**
 * "Lengkapi data" on a klaim langsung: what was not in hand when the claim
 * was entered. Every field starts with what is recorded; emptying one clears
 * it. Dates only for whoever may back-date, and a date is set, never cleared.
 * The unit itself (name, Accurate code) is corrected through "Ubah data tiket".
 */
export default function DirectClaimDataButton({
  rmaCaseId,
  rmaCode,
  store,
  wentOut,
  hasDecision,
  mayBackdate,
  today,
  vendorNames,
  values,
  missing,
}: {
  rmaCaseId: string;
  rmaCode: string;
  store: boolean;
  wentOut: boolean;
  hasDecision: boolean;
  mayBackdate: boolean;
  today: string;
  vendorNames: string[];
  values: DirectClaimValues;
  missing: number;
}) {
  const router = useRouter();
  const uid = useId();
  const id = (n: string) => `${uid}-${n}`;
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    const fd = new FormData(e.currentTarget);
    fd.set("rma_case_id", rmaCaseId);
    startTransition(async () => {
      try {
        const res = await updateDirectClaimAction(fd);
        if ("error" in res) {
          setError(res.error);
          return;
        }
        toast.success(res.changed === 0 ? "Tidak ada yang berubah." : "Data klaim tersimpan.");
        setOpen(false);
        router.refresh();
      } catch (err) {
        if (isHandledActionError(err)) return;
        setError("Gagal menyimpan data. Coba lagi.");
      }
    });
  };

  const date = (name: keyof DirectClaimValues, label: string) => (
    <FormField label={label} htmlFor={id(name)}>
      <Input id={id(name)} name={name} type="date" min={EARLIEST_CLAIM_DAY} max={today} defaultValue={values[name]} />
    </FormField>
  );
  const text = (name: keyof DirectClaimValues, label: string, opts: { mono?: boolean; maxLength?: number; inputMode?: "tel" } = {}) => (
    <FormField label={label} htmlFor={id(name)}>
      <Input
        id={id(name)}
        name={name}
        maxLength={opts.maxLength ?? 191}
        inputMode={opts.inputMode}
        defaultValue={values[name]}
        className={opts.mono ? "font-mono" : undefined}
      />
    </FormField>
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (pending) return;
        setOpen(o);
        if (o) setError(null);
      }}
    >
      <Button type="button" variant={missing > 0 ? "default" : "outline"} size="sm" onClick={() => setOpen(true)}>
        <ClipboardPen aria-hidden="true" /> Lengkapi data
      </Button>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Lengkapi data {rmaCode}</DialogTitle>
          <DialogDescription>
            Isi yang sudah diketahui; sisanya boleh kosong. Nama barang dan kode Accurate diubah lewat &quot;Ubah data tiket&quot;.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <div className="grid items-start gap-4 sm:grid-cols-2">
            {store ? (
              <>
                {text("stock_origin", "Asal stok", { maxLength: 500 })}
                {text("stock_transfer_number", "Nomor pemindahan stok", { mono: true })}
              </>
            ) : (
              <>
                {text("customer_name", "Nama customer")}
                {text("customer_phone", "Nomor HP", { inputMode: "tel", maxLength: 20 })}
              </>
            )}
            {text("device_sn", "Serial number", { mono: true })}
            {text("legacy_claim_code", "Kode klaim lama", { mono: true })}
          </div>

          {wentOut && (
            <div className="grid items-start gap-4 sm:grid-cols-2">
              <FormField label="Vendor" htmlFor={id("vendor")} help="Kosong = tidak diubah.">
                <Input id={id("vendor")} name="vendor_name" list={id("vendor-list")} maxLength={191} autoComplete="off" defaultValue={values.vendor_name} />
                <datalist id={id("vendor-list")}>
                  {vendorNames.map((n) => (
                    <option key={n} value={n} />
                  ))}
                </datalist>
              </FormField>
              {store
                ? text("vendor_rma_number", "Nomor klaim pemasok", { mono: true })
                : text("customer_ticket_number", "Nomor tiket user", { mono: true })}
              {text("shipping_tracking", "Nomor resi", { mono: true })}
            </div>
          )}

          {mayBackdate && (
            <div className="grid items-start gap-4 sm:grid-cols-3">
              {date("claim_date", "Tanggal klaim masuk")}
              {wentOut && date("submitted_date", "Tanggal kirim ke vendor")}
              {hasDecision && date("decided_date", "Tanggal keputusan")}
            </div>
          )}

          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Batal
            </Button>
            <Button type="submit" disabled={pending}>
              {pending && <Loader2 aria-hidden="true" className="animate-spin" />} Simpan
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
