"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import toast from "react-hot-toast";
import { Loader2, RefreshCw } from "lucide-react";
import { setHrisSourceAction, syncHrisScheduleAction } from "@/app/actions/hris-schedule";
import { isHandledActionError } from "@/lib/navigation-signal";
import { ConfirmDialog } from "@/components/app/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";

export function SyncButton({ disabled }: { disabled: boolean }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  const run = () =>
    start(async () => {
      try {
        const res = await syncHrisScheduleAction();
        if ("error" in res) toast.error(res.error);
        else toast.success(res.success);
        router.refresh();
      } catch (e) {
        if (!isHandledActionError(e)) toast.error("Gagal menarik jadwal. Coba lagi.");
      }
    });
  return (
    <Button onClick={run} disabled={disabled || pending}>
      {pending ? <Loader2 aria-hidden className="animate-spin" /> : <RefreshCw aria-hidden />} Tarik sekarang
    </Button>
  );
}

/** Which month starts using HRIS leave; "" is this app's own records. */
export function SourceForm({ current, options }: { current: string; options: { month: string; label: string }[] }) {
  const [value, setValue] = useState(current);
  const router = useRouter();
  const chosen = options.find((o) => o.month === value)?.label;
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
      <label className="flex flex-1 flex-col gap-1.5 text-sm font-medium">
        Cuti untuk menghitung target
        <NativeSelect value={value} onChange={(e) => setValue(e.target.value)}>
          <option value="">Catatan aplikasi ini</option>
          {options.map((o) => (
            <option key={o.month} value={o.month}>
              Data HRIS mulai {o.label}
            </option>
          ))}
        </NativeSelect>
      </label>
      <ConfirmDialog
        trigger={<Button variant="outline" disabled={value === current} />}
        triggerLabel="Simpan"
        title={value ? "Pakai cuti dari HRIS?" : "Kembali ke catatan aplikasi ini?"}
        description={
          value
            ? `Target semua teknisi untuk ${chosen} dan bulan sesudahnya dihitung ulang dari jadwal HRIS. Bulan yang sudah dikunci tidak berubah.`
            : "Target bulan yang belum dikunci dihitung ulang dari cuti yang dicatat di aplikasi ini."
        }
        confirmLabel="Simpan"
        onConfirm={async () => {
          const res = await setHrisSourceAction(value);
          if ("error" in res) throw new Error(res.error);
          toast.success(res.success);
          router.refresh();
        }}
      />
    </div>
  );
}
