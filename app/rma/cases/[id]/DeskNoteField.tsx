"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import toast from "react-hot-toast";
import { Loader2, Pencil, Plus } from "lucide-react";
import { updateRmaDeskNoteAction } from "@/app/actions/rma";
import { FormField } from "@/components/app/FormField";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { DESK_NOTE_MAX } from "@/lib/rma/desk-note";
import { isHandledActionError } from "@/lib/navigation-signal";

/**
 * "Keterangan" in the Tiket Asal card of an RMA case: the desk's note, edited
 * at any time (lib/rma/desk-note.ts). `mayEdit` only hides the button; the
 * action checks the role itself.
 */
export default function DeskNoteField({
  rmaCaseId,
  rmaCode,
  note,
  updatedBy,
  updatedAt,
  mayEdit,
}: {
  rmaCaseId: string;
  rmaCode: string;
  note: string | null;
  updatedBy: string | null;
  /** Already formatted on the server (WIB). */
  updatedAt: string | null;
  mayEdit: boolean;
}) {
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState(note ?? "");

  if (!note && !mayEdit) return null;

  const submit = (formData: FormData) => {
    setError(null);
    formData.set("rma_case_id", rmaCaseId);
    startTransition(async () => {
      try {
        const res = await updateRmaDeskNoteAction(formData);
        if ("error" in res && res.error) {
          setError(res.error);
          return;
        }
        toast.success("Keterangan tersimpan.");
        setOpen(false);
        router.refresh();
      } catch (err) {
        if (isHandledActionError(err)) return;
        setError("Gagal menyimpan keterangan. Coba lagi.");
      }
    });
  };

  return (
    <div style={{ gridColumn: "1 / -1" }}>
      <div
        data-slot="rma-desk-note"
        className="flex flex-col gap-2 rounded-lg border border-tone-amber-border bg-tone-amber-bg px-4 py-3 sm:flex-row sm:items-start sm:justify-between"
      >
        <div className="min-w-0 flex-1">
          <p className="mb-1 text-xs font-medium text-tone-amber-fg">Keterangan</p>
          {note ? (
            <p className="font-medium whitespace-pre-line text-foreground" style={{ wordBreak: "break-word" }}>
              {note}
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">Belum ada keterangan.</p>
          )}
          {note && (updatedBy || updatedAt) && (
            <p className="mt-1 text-xs text-muted-foreground">
              Diubah{updatedBy ? ` oleh ${updatedBy}` : ""}
              {updatedAt ? ` · ${updatedAt}` : ""}
            </p>
          )}
        </div>
        {mayEdit && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0 self-start bg-card"
            onClick={() => {
              setDraft(note ?? "");
              setError(null);
              setOpen(true);
            }}
          >
            {note ? <Pencil aria-hidden="true" /> : <Plus aria-hidden="true" />}
            {note ? "Ubah keterangan" : "Tambah keterangan"}
          </Button>
        )}
      </div>

      <Dialog
        open={open}
        onOpenChange={(o) => {
          if (pending) return;
          setOpen(o);
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Keterangan {rmaCode}</DialogTitle>
            <DialogDescription>
              Catatan kondisi case saat ini. Bisa diubah kapan saja, tanpa pindah tahap. Hanya untuk internal, tidak tampil ke customer.
            </DialogDescription>
          </DialogHeader>
          <form action={submit} className="flex flex-col gap-4">
            <FormField label="Keterangan" htmlFor={`${id}-note`}>
              <Textarea
                id={`${id}-note`}
                name="desk_note"
                rows={5}
                maxLength={DESK_NOTE_MAX}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder="mis. Baut kurang, sedang dicarikan di toko terdekat"
                autoFocus
              />
            </FormField>
            <p className="-mt-2 text-xs text-muted-foreground">
              {draft.length}/{DESK_NOTE_MAX} · Kosongkan lalu simpan untuk menghapus.
            </p>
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
    </div>
  );
}
