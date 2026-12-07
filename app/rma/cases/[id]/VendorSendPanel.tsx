"use client";

import { useEffect, useEffectEvent, useId, useState, useSyncExternalStore } from "react";
import toast from "react-hot-toast";
import { Copy, ExternalLink, Film, Image as ImageIcon, Loader2, Mail, MessageCircle, Send, Share2 } from "lucide-react";
import {
  logVendorSendAction,
  prepareVendorSendAction,
  type VendorSendChannel,
  type VendorSendData,
} from "@/app/actions/rma-vendor-send";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { downloadHref } from "@/lib/download-name";
import { isHandledActionError } from "@/lib/navigation-signal";
import {
  VENDOR_MESSAGE_KINDS,
  formatWhatsapp,
  mailtoHref,
  whatsappHref,
  type VendorMessageKind,
} from "@/lib/rma/vendor-send";

/** Set by RmaActionPanel after "Ajukan ke Vendor", so the dialog opens on its own once. */
export function vendorSendOpenKey(rmaCaseId: string): string {
  return `rma-vendor-send:${rmaCaseId}`;
}

const MIME_BY_EXT: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  heic: "image/heic",
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  "3gp": "video/3gpp",
};

function extOf(url: string): string {
  const name = url.split(/[?#]/)[0].split("/").pop() ?? "";
  return name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
}

/** Whether this browser can hand files to another app (Android's share sheet). */
function canShareFilesNow(): boolean {
  try {
    return (
      typeof navigator !== "undefined" &&
      typeof navigator.canShare === "function" &&
      navigator.canShare({ files: [new File(["x"], "x.jpg", { type: "image/jpeg" })] })
    );
  } catch {
    return false;
  }
}
const noSubscribe = () => () => {};

function logSend(rmaCaseId: string, channel: VendorSendChannel, fileCount = 0) {
  void logVendorSendAction(rmaCaseId, channel, fileCount).catch(() => {});
}

/**
 * "Kirim ke Vendor" on an RMA case: the claim message for the vendor's
 * WhatsApp or e-mail, with the technician's photos and videos.
 *
 * A wa.me or mailto: link cannot carry a file, so the files go two ways. On a
 * phone that can share files (Android), "Siapkan file" fetches them and
 * "Bagikan ke WhatsApp" hands them to the share sheet with the message — the
 * vendor's chat is picked there. Everywhere, the message carries the link to
 * the evidence page (/v/[code]) as well. Rules: lib/rma/vendor-send.ts.
 */
export default function VendorSendPanel({
  rmaCaseId,
  vendorName,
  whatsapp,
  email,
}: {
  rmaCaseId: string;
  vendorName: string | null;
  whatsapp: string | null;
  email: string | null;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<VendorSendData | null>(null);
  const [kind, setKind] = useState<VendorMessageKind>("submit");
  const [text, setText] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [prepared, setPrepared] = useState<File[] | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const canShareFiles = useSyncExternalStore(noSubscribe, canShareFilesNow, () => false);

  const load = async () => {
    setOpen(true);
    setError(null);
    setPrepared(null);
    setLoading(true);
    try {
      const res = await prepareVendorSendAction(rmaCaseId);
      if ("error" in res) {
        setError(res.error);
        return;
      }
      setData(res.data);
      setKind(res.data.defaultKind);
      setText(res.data.messages[res.data.defaultKind].body);
      setSelected(new Set(res.data.files.map((f) => f.id)));
    } catch (err) {
      if (isHandledActionError(err)) return;
      setError("Gagal menyiapkan pesan untuk vendor. Coba lagi.");
    } finally {
      setLoading(false);
    }
  };

  // Opened on its own once, right after the desk recorded "Ajukan ke Vendor".
  const openFromFlag = useEffectEvent(() => void load());
  useEffect(() => {
    const key = vendorSendOpenKey(rmaCaseId);
    if (sessionStorage.getItem(key) !== "1") return;
    sessionStorage.removeItem(key);
    const t = setTimeout(openFromFlag, 0);
    return () => clearTimeout(t);
  }, [rmaCaseId]);

  const pickKind = (k: VendorMessageKind) => {
    if (!data) return;
    setKind(k);
    setText(data.messages[k].body);
  };

  const toggleFile = (fileId: string) => {
    setPrepared(null);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(fileId)) next.delete(fileId);
      else next.add(fileId);
      return next;
    });
  };

  const copyText = async (log = true) => {
    try {
      await navigator.clipboard.writeText(text);
      if (log) {
        toast.success("Pesan disalin.");
        logSend(rmaCaseId, "copy");
      }
    } catch {
      if (log) toast.error("Pesan tidak bisa disalin di browser ini. Blok teksnya lalu salin manual.");
    }
  };

  // Fetched before the share, because the share must follow the tap directly:
  // a browser refuses navigator.share once a long download has passed.
  const prepareFiles = async () => {
    if (!data) return;
    const chosen = data.files.filter((f) => selected.has(f.id));
    if (chosen.length === 0) {
      toast.error("Pilih minimal satu file.");
      return;
    }
    setProgress({ done: 0, total: chosen.length });
    const files: File[] = [];
    try {
      for (const f of chosen) {
        const res = await fetch(downloadHref(f.url, f.fileName));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        const ext = extOf(f.url);
        const type = MIME_BY_EXT[ext] ?? (blob.type || "application/octet-stream");
        files.push(new File([blob], ext ? `${f.fileName}.${ext}` : f.fileName, { type }));
        setProgress({ done: files.length, total: chosen.length });
      }
    } catch (err) {
      console.error("[vendor send] file fetch failed:", err);
      toast.error("File gagal diambil. Periksa koneksi lalu coba lagi, atau kirim lewat link saja.");
      setProgress(null);
      return;
    }
    setProgress(null);
    if (!navigator.canShare?.({ files })) {
      toast.error("HP ini tidak bisa membagikan file ini sekaligus. Kurangi file, atau kirim lewat link saja.");
      return;
    }
    setPrepared(files);
  };

  const shareFiles = async () => {
    if (!prepared || !data) return;
    // Copied first: WhatsApp sometimes keeps the files and drops the text.
    void copyText(false);
    try {
      await navigator.share({ files: prepared, text, title: data.messages[kind].subject });
      logSend(rmaCaseId, "whatsapp_files", prepared.length);
      toast.success("Pesan juga sudah disalin — tempel di chat kalau tidak ikut terkirim.");
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return; // closed the share sheet
      console.error("[vendor send] share failed:", err);
      toast.error("Gagal membuka menu Bagikan. Ketuk sekali lagi.");
    }
  };

  const busy = progress !== null;
  const chosenCount = data ? data.files.filter((f) => selected.has(f.id)).length : 0;
  const waNumber = data?.whatsapp ?? whatsapp;
  const mailAddress = data?.email ?? email;

  return (
    <div data-slot="rma-vendor-send" className="flex flex-col gap-3 rounded-xl border border-border bg-card p-5 shadow-xs">
      <div className="flex flex-col gap-1">
        <h3 className="text-base font-semibold text-foreground">Kirim ke Vendor</h3>
        <p className="text-sm text-muted-foreground">
          Pesan klaim beserta foto &amp; video pengecekan teknisi{vendorName ? ` untuk ${vendorName}` : ""}.
        </p>
      </div>
      <ul className="flex flex-col gap-1 text-sm">
        {whatsapp && (
          <li className="flex items-center gap-2 text-foreground">
            <MessageCircle aria-hidden="true" className="size-4 text-tone-green-fg" /> WhatsApp {formatWhatsapp(whatsapp)}
          </li>
        )}
        {email && (
          <li className="flex items-center gap-2 break-all text-foreground">
            <Mail aria-hidden="true" className="size-4 text-primary" /> {email}
          </li>
        )}
        {!whatsapp && !email && (
          <li className="rounded-md border border-tone-amber-border bg-tone-amber-bg px-3 py-2 text-tone-amber-fg">
            Kontak vendor belum ada atau tidak valid. Pesan tetap bisa dikirim — pilih kontaknya di WhatsApp. Lengkapi di
            Daftar Vendor.
          </li>
        )}
      </ul>
      <Button type="button" onClick={() => void load()} disabled={loading}>
        {loading ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Send aria-hidden="true" />}
        Kirim ke Vendor
      </Button>

      <Dialog
        open={open}
        onOpenChange={(o) => {
          if (busy) return;
          setOpen(o);
        }}
      >
        <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Kirim klaim ke {data?.vendorName ?? vendorName ?? "vendor"}</DialogTitle>
            <DialogDescription>
              Periksa pesannya, lalu kirim. Pesan tidak memuat nama atau nomor customer.
            </DialogDescription>
          </DialogHeader>

          {loading && !data && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 aria-hidden="true" className="size-4 animate-spin" /> Menyiapkan pesan…
            </p>
          )}
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {data && (
            <div className="flex flex-col gap-5">
              <div className="flex flex-wrap gap-2" role="group" aria-label="Jenis pesan">
                {VENDOR_MESSAGE_KINDS.map((k) => (
                  <Button
                    key={k.kind}
                    type="button"
                    size="sm"
                    variant={kind === k.kind ? "default" : "outline"}
                    aria-pressed={kind === k.kind}
                    onClick={() => pickKind(k.kind)}
                  >
                    {k.label}
                  </Button>
                ))}
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor={`${id}-text`} className="text-sm font-medium text-foreground">
                  Pesan
                </label>
                <Textarea
                  id={`${id}-text`}
                  rows={12}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  className="font-mono text-[0.8125rem]"
                />
                <p className="text-xs text-muted-foreground">
                  Bisa diubah sebelum dikirim. Link bukti:{" "}
                  <a href={data.evidenceUrl} target="_blank" rel="noopener noreferrer" className="text-primary underline">
                    buka halaman bukti <ExternalLink aria-hidden="true" className="inline size-3" />
                  </a>
                </p>
              </div>

              <fieldset className="flex flex-col gap-2">
                <legend className="mb-1 text-sm font-medium text-foreground">
                  File bukti ({chosenCount} dari {data.files.length} dipilih)
                </legend>
                {data.files.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    Belum ada foto atau video pengecekan teknisi di tiket ini.
                  </p>
                ) : (
                  <ul className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                    {data.files.map((f) => (
                      <li key={f.id}>
                        <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md px-2 hover:bg-muted">
                          <input
                            type="checkbox"
                            className="size-4 accent-[var(--primary)]"
                            checked={selected.has(f.id)}
                            onChange={() => toggleFile(f.id)}
                            disabled={busy}
                          />
                          {f.fileType === "video" ? (
                            <Film aria-hidden="true" className="size-4 text-muted-foreground" />
                          ) : (
                            <ImageIcon aria-hidden="true" className="size-4 text-muted-foreground" />
                          )}
                          <span className="text-sm text-foreground">{f.label}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
              </fieldset>

              {canShareFiles && data.files.length > 0 && (
                <div className="flex flex-col gap-2 rounded-lg border border-tone-green-border bg-tone-green-bg p-3">
                  <p className="text-sm font-medium text-tone-green-fg">Kirim file asli dari HP</p>
                  <p className="text-xs text-tone-green-fg">
                    Pilih WhatsApp di menu Bagikan, lalu pilih chat {data.vendorName ?? "vendor"}
                    {waNumber ? ` (${formatWhatsapp(waNumber)})` : ""}. Pesannya ikut disalin.
                  </p>
                  {prepared ? (
                    <Button type="button" onClick={() => void shareFiles()}>
                      <Share2 aria-hidden="true" /> Bagikan ke WhatsApp ({prepared.length} file)
                    </Button>
                  ) : (
                    <Button type="button" variant="outline" className="bg-card" onClick={() => void prepareFiles()} disabled={busy || chosenCount === 0}>
                      {busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Share2 aria-hidden="true" />}
                      {busy ? `Mengambil file ${progress.done}/${progress.total}…` : `Siapkan ${chosenCount} file`}
                    </Button>
                  )}
                </div>
              )}

              <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                <a
                  href={whatsappHref(waNumber, text)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={buttonVariants({ variant: canShareFiles ? "outline" : "default" })}
                  onClick={() => logSend(rmaCaseId, "whatsapp")}
                >
                  <MessageCircle aria-hidden="true" />
                  {waNumber ? "Buka chat WhatsApp vendor" : "Buka WhatsApp (pilih kontak)"}
                </a>
                {mailAddress && (
                  <a
                    href={mailtoHref(mailAddress, data.messages[kind].subject, text)}
                    className={buttonVariants({ variant: "outline" })}
                    onClick={() => logSend(rmaCaseId, "email")}
                  >
                    <Mail aria-hidden="true" /> Kirim via Email
                  </a>
                )}
                <Button type="button" variant="outline" onClick={() => void copyText()}>
                  <Copy aria-hidden="true" /> Salin pesan
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Chat WhatsApp dan email hanya membawa teks; foto &amp; video sampai lewat link di dalam pesan.
              </p>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
