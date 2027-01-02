import { DatabaseZap } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

/** Administrators only, on every page, until the SQL is run (lib/migrations.ts). */
export default function MigrationBanner({ missing }: { missing: readonly string[] }) {
  if (missing.length === 0) return null;
  return (
    <div data-slot="migration-banner" className="px-4 pt-4 md:px-6">
      <Alert variant="destructive">
        <DatabaseZap aria-hidden="true" />
        <AlertTitle>{missing.length} pembaruan database belum terpasang</AlertTitle>
        <AlertDescription>
          <p>
            Versi aplikasi ini membutuhkannya, jadi sebagian fitur bisa gagal. Jalankan SQL-nya di VPS. Peringatan ini hilang sendiri setelah
            terpasang.
          </p>
          <ul className="mt-1 list-disc pl-5">
            {missing.map((name) => (
              <li key={name} className="break-all font-mono text-xs">
                {name}
              </li>
            ))}
          </ul>
        </AlertDescription>
      </Alert>
    </div>
  );
}
