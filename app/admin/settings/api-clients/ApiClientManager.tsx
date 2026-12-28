"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import toast from "react-hot-toast";
import { Check, Copy, KeyRound, Loader2, Plus, RotateCcw, ShieldOff, SlidersHorizontal } from "lucide-react";
import { createApiClientAction, revokeApiClientAction, rotateApiClientAction, updateApiClientScopesAction } from "@/app/actions/api-clients";
import { ConfirmDialog } from "@/components/app/ConfirmDialog";
import { EmptyState } from "@/components/app/EmptyState";
import { FormField } from "@/components/app/FormField";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { API_SCOPES, API_SCOPE_INFO, MAX_CLIENT_NAME, type ApiScope } from "@/lib/api-clients/scopes";
import { isHandledActionError } from "@/lib/navigation-signal";
import { formatDateTime } from "@/lib/utils";

export type ApiClientRow = {
  id: string;
  name: string;
  tokenPrefix: string;
  scopes: ApiScope[];
  createdBy: string;
  createdAt: string;
  rotatedAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
};

/** The token, once: after this dialog closes nobody can see it again. */
function TokenDialog({ shown, onClose }: { shown: { name: string; token: string } | null; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    if (!shown) return;
    try {
      await navigator.clipboard.writeText(shown.token);
      setCopied(true);
    } catch {
      toast.error("Tidak bisa menyalin otomatis. Pilih teksnya lalu salin manual.");
    }
  }
  return (
    <Dialog
      open={shown !== null}
      onOpenChange={(open) => {
        if (!open) {
          setCopied(false);
          onClose();
        }
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-lg font-semibold">Token {shown?.name}</DialogTitle>
          <DialogDescription>
            Salin sekarang dan simpan di sistem tujuan. Token ini <strong className="text-foreground">tidak akan ditampilkan lagi</strong>; bila hilang,
            buat token baru dengan &quot;Ganti token&quot;.
          </DialogDescription>
        </DialogHeader>
        <code className="block rounded-lg border border-border bg-muted px-3 py-3 font-mono text-sm break-all select-all">{shown?.token}</code>
        <DialogFooter>
          <Button variant="outline" onClick={copy}>
            {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
            {copied ? "Tersalin" : "Salin token"}
          </Button>
          <Button
            onClick={() => {
              setCopied(false);
              onClose();
            }}
          >
            Sudah disimpan
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The scopes as tick boxes; none ticked for a new client, so each one is a choice. */
function ScopeFields({ current = [] }: { current?: readonly ApiScope[] }) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium">Izin</legend>
      {API_SCOPES.map((s) => (
        <label key={s} className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-border px-3 py-2.5 hover:bg-muted/40">
          <input type="checkbox" name="scopes" value={s} defaultChecked={current.includes(s)} className="mt-0.5 size-4 shrink-0 accent-primary" />
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="text-sm font-medium">
              {API_SCOPE_INFO[s].label} <code className="text-xs text-muted-foreground">{s}</code>
            </span>
            <span className="text-xs text-muted-foreground">{API_SCOPE_INFO[s].hint}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/** What an existing client may read; its token stays as it is. */
function EditScopesDialog({ client }: { client: ApiClientRow }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function submit(formData: FormData) {
    setError(null);
    startTransition(async () => {
      try {
        const res = await updateApiClientScopesAction(client.id, formData);
        if ("error" in res) {
          setError(res.error);
          return;
        }
        setOpen(false);
        toast.success(`Izin client ${client.name} disimpan.`);
        router.refresh();
      } catch (e) {
        if (isHandledActionError(e)) return;
        setError("Gagal menyimpan izin. Coba lagi.");
      }
    });
  }

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        <SlidersHorizontal aria-hidden="true" /> Ubah izin
      </Button>
      <Dialog open={open} onOpenChange={(next) => !pending && setOpen(next)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-lg font-semibold">Izin {client.name}</DialogTitle>
            <DialogDescription>Tokennya tetap sama; perubahan berlaku untuk permintaan berikutnya.</DialogDescription>
          </DialogHeader>
          <form action={submit} className="flex flex-col gap-4">
            <ScopeFields current={client.scopes} />
            {error && (
              <p role="alert" className="rounded-lg bg-tone-red-bg px-3 py-2 text-sm text-tone-red-fg">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={pending} onClick={() => setOpen(false)}>
                Batal
              </Button>
              <Button type="submit" disabled={pending} aria-busy={pending || undefined}>
                {pending && <Loader2 aria-hidden="true" className="animate-spin" />}
                Simpan izin
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

function CreateClientDialog({ onCreated }: { onCreated: (shown: { name: string; token: string }) => void }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function submit(formData: FormData) {
    setError(null);
    startTransition(async () => {
      try {
        const res = await createApiClientAction(formData);
        if ("error" in res) {
          setError(res.error);
          return;
        }
        setOpen(false);
        onCreated({ name: String(formData.get("name") ?? "").trim(), token: res.token });
        router.refresh();
      } catch (e) {
        if (isHandledActionError(e)) return;
        setError("Gagal membuat client. Coba lagi.");
      }
    });
  }

  return (
    <>
      <Button onClick={() => setOpen(true)} className="self-start">
        <Plus aria-hidden="true" /> Buat client
      </Button>
      <Dialog open={open} onOpenChange={(next) => !pending && setOpen(next)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-lg font-semibold">Client API baru</DialogTitle>
            <DialogDescription>Tokennya tampil sekali setelah disimpan.</DialogDescription>
          </DialogHeader>
          <form action={submit} className="flex flex-col gap-4">
            <FormField label="Nama client" htmlFor="api-client-name" required>
              <Input id="api-client-name" name="name" required maxLength={MAX_CLIENT_NAME} placeholder="HRIS" autoComplete="off" />
            </FormField>
            <ScopeFields />
            {error && (
              <p role="alert" className="rounded-lg bg-tone-red-bg px-3 py-2 text-sm text-tone-red-fg">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={pending} onClick={() => setOpen(false)}>
                Batal
              </Button>
              <Button type="submit" disabled={pending} aria-busy={pending || undefined}>
                {pending && <Loader2 aria-hidden="true" className="animate-spin" />}
                Buat & tampilkan token
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function ApiClientManager({ clients }: { clients: ApiClientRow[] }) {
  const router = useRouter();
  const [shown, setShown] = useState<{ name: string; token: string } | null>(null);

  async function rotate(c: ApiClientRow) {
    const res = await rotateApiClientAction(c.id);
    if ("error" in res) throw new Error(res.error);
    setShown({ name: c.name, token: res.token });
    router.refresh();
  }
  async function revoke(c: ApiClientRow) {
    const res = await revokeApiClientAction(c.id);
    if ("error" in res) throw new Error(res.error);
    toast.success(`Client ${c.name} dicabut.`);
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-4">
      <CreateClientDialog onCreated={setShown} />
      {clients.length === 0 ? (
        <EmptyState icon={KeyRound} title="Belum ada client API" description="Buat client untuk sistem yang perlu membaca data, misalnya HRIS." />
      ) : (
        <ul className="flex flex-col gap-3">
          {clients.map((c) => {
            const revoked = c.revokedAt !== null;
            return (
              <li key={c.id} className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 md:flex-row md:items-start md:justify-between">
                <div className="flex min-w-0 flex-col gap-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">{c.name}</span>
                    <span
                      className={
                        revoked
                          ? "rounded-full bg-tone-red-bg px-2 py-0.5 text-xs font-medium text-tone-red-fg"
                          : "rounded-full bg-tone-green-bg px-2 py-0.5 text-xs font-medium text-tone-green-fg"
                      }
                    >
                      {revoked ? "Dicabut" : "Aktif"}
                    </span>
                  </div>
                  <span className="text-sm text-muted-foreground">
                    Token <code className="font-mono">{c.tokenPrefix}…</code> · izin {c.scopes.length === 0 ? "—" : c.scopes.join(", ")}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    Dibuat {formatDateTime(c.createdAt)} oleh {c.createdBy}
                    {c.rotatedAt && <> · token diganti {formatDateTime(c.rotatedAt)}</>}
                    {c.revokedAt && <> · dicabut {formatDateTime(c.revokedAt)}</>}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    Terakhir dipakai: {c.lastUsedAt ? formatDateTime(c.lastUsedAt) : "belum pernah"}
                  </span>
                </div>
                <div className="flex shrink-0 flex-wrap gap-2">
                  {!revoked && <EditScopesDialog client={c} />}
                  <ConfirmDialog
                    trigger={<Button variant="outline" size="sm" />}
                    triggerLabel={
                      <>
                        <RotateCcw aria-hidden="true" /> {revoked ? "Aktifkan (token baru)" : "Ganti token"}
                      </>
                    }
                    title={revoked ? `Aktifkan lagi ${c.name}?` : `Ganti token ${c.name}?`}
                    description={
                      revoked
                        ? "Client aktif lagi dengan token baru. Token lamanya tetap tidak berlaku."
                        : "Token lama langsung tidak berlaku. Sistem yang memakainya harus diisi token baru."
                    }
                    confirmLabel={revoked ? "Aktifkan" : "Ganti token"}
                    onConfirm={() => rotate(c)}
                  />
                  {!revoked && (
                    <ConfirmDialog
                      trigger={<Button variant="outline" size="sm" className="text-destructive" />}
                      triggerLabel={
                        <>
                          <ShieldOff aria-hidden="true" /> Cabut
                        </>
                      }
                      title={`Cabut ${c.name}?`}
                      description="Semua permintaan dengan token ini langsung ditolak (401)."
                      confirmLabel="Cabut"
                      variant="destructive"
                      onConfirm={() => revoke(c)}
                    />
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <TokenDialog shown={shown} onClose={() => setShown(null)} />
    </div>
  );
}
