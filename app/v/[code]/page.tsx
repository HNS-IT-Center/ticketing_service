import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Download, MapPin } from "lucide-react";
import { loadVendorEvidence } from "./evidence";

export const metadata: Metadata = {
  title: "Bukti Klaim Garansi — HNS IT Center",
  robots: { index: false, follow: false },
};

function dateText(d: Date): string {
  return d.toLocaleDateString("id-ID", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Jakarta" });
}

function Fact({ label, value, mono = false }: { label: string; value: string | null | undefined; mono?: boolean }) {
  if (!value?.trim()) return null;
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={`font-medium break-words text-foreground ${mono ? "font-mono" : ""}`}>{value}</dd>
    </div>
  );
}

function Section({ title, text }: { title: string; text: string | null }) {
  if (!text?.trim()) return null;
  return (
    <section className="flex flex-col gap-1.5">
      <h2 className="text-sm font-semibold text-foreground">{title}</h2>
      <p className="text-sm whitespace-pre-line break-words text-muted-foreground">{text}</p>
    </section>
  );
}

/**
 * /v/[code] — the technician's evidence for a warranty claim, for the vendor.
 *
 * The link goes out with the claim message from the RMA case page ("Kirim ke
 * Vendor"). No sign-in: the random code is the key. Shows the unit, the
 * findings and the photos and videos — never the customer (owner, 2026-12-07).
 */
export default async function VendorEvidencePage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const evidence = await loadVendorEvidence(code);
  if (!evidence) notFound();

  const { ticket } = evidence;
  const unit =
    ticket.device_brand && ticket.device_name && !ticket.device_name.toLowerCase().includes(ticket.device_brand.toLowerCase())
      ? `${ticket.device_brand} ${ticket.device_name}`
      : ticket.device_name || ticket.device_brand;

  return (
    <div data-slot="vendor-evidence" className="flex min-h-screen flex-col items-center bg-background px-4 py-8">
      <div className="flex w-full max-w-[760px] flex-col gap-6">
        <header className="flex items-center justify-center gap-3.5">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-hns.jpg" alt="HNS IT Center" className="size-12 rounded-[10px] object-cover" />
          <div className="flex flex-col items-start">
            <div className="text-xl leading-tight font-extrabold tracking-tight text-foreground">HNS IT Center</div>
            <div className="mt-0.5 text-sm font-medium text-muted-foreground">Bukti Klaim Garansi</div>
          </div>
        </header>

        <article className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
          <div className="bg-[linear-gradient(135deg,var(--primary),var(--accent-brand))] px-5 py-6 md:px-7">
            <div className="mb-1 text-xs text-white/80">Nomor RMA</div>
            <div className="font-mono text-[1.375rem] font-extrabold text-white">{evidence.rma_code}</div>
            {ticket.store_location && (
              <div className="mt-3 flex items-center gap-1.5 text-[0.8125rem] text-white/85">
                <MapPin aria-hidden="true" className="size-3.5" />
                {ticket.store_location.name}
              </div>
            )}
          </div>

          <div className="flex flex-col gap-5 px-5 py-6 md:px-7">
            <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Fact label="Unit" value={unit} />
              <Fact label="Serial Number" value={ticket.device_sn} mono />
              <Fact
                label="Tanggal Pembelian"
                value={ticket.warranty_detail?.purchase_date ? dateText(ticket.warranty_detail.purchase_date) : null}
              />
              <Fact label="Diajukan ke Vendor" value={evidence.submitted_at ? dateText(evidence.submitted_at) : null} />
            </dl>
            <Section title="Keluhan" text={evidence.fault_description} />
            <Section title="Hasil Pengecekan Teknisi" text={evidence.test_result} />
            <Section title="Kondisi Fisik" text={evidence.physical_condition} />
          </div>
        </article>

        <section className="flex flex-col gap-3" aria-labelledby="bukti-judul">
          <h2 id="bukti-judul" className="text-base font-semibold text-foreground">
            Foto &amp; Video Bukti ({evidence.files.length})
          </h2>
          {evidence.files.length === 0 ? (
            <p className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">
              Belum ada foto atau video pada klaim ini.
            </p>
          ) : (
            <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {evidence.files.map((f) => (
                <li key={f.id} className="flex flex-col overflow-hidden rounded-xl border border-border bg-card">
                  {f.file_type === "video" ? (
                    <video
                      src={f.file_url}
                      controls
                      playsInline
                      preload="metadata"
                      className="aspect-video w-full bg-black"
                    />
                  ) : (
                    <a href={f.file_url} target="_blank" rel="noopener noreferrer" title={`Buka ${f.label}`}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={f.file_url} alt={f.label} loading="lazy" className="aspect-video w-full bg-muted object-cover" />
                    </a>
                  )}
                  <div className="flex items-center justify-between gap-3 px-4 py-3">
                    <span className="text-sm font-medium text-foreground">{f.label}</span>
                    <a
                      href={`/v/${code}/unduh/${f.id}`}
                      className="inline-flex min-h-11 items-center gap-1.5 rounded-md px-3 text-sm font-medium text-primary hover:bg-muted"
                    >
                      <Download aria-hidden="true" className="size-4" />
                      Unduh
                    </a>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <p className="text-center text-xs text-muted-foreground">
          Halaman ini dibagikan Tim RMA HNS IT Center untuk keperluan klaim garansi.
        </p>
      </div>
    </div>
  );
}
