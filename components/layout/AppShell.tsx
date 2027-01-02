import type { Role } from "@prisma/client";
import { db } from "@/lib/db";
import { accessFor } from "@/lib/access-server";
import { navFor } from "@/lib/nav";
import { destinationForRoleName, isRole, type Portal } from "@/lib/routes";
import type { SessionPayload } from "@/lib/session";
import DashboardShell from "@/components/layout/DashboardShell";
import AnnouncementDialog from "@/components/layout/AnnouncementDialog";
import MigrationBanner from "@/components/layout/MigrationBanner";
import { isAdminRole } from "@/lib/admin-roles";
import { loadMissingMigrations } from "@/lib/migrations";
import { loadAnnouncement } from "@/lib/announcements/load";
import { requestNow } from "@/lib/clock";

/**
 * The frame of every staff page: one sidebar, built here from what this
 * person may open (lib/nav.ts + Pengaturan Akses). The frame follows the
 * person, not the page — an administrator on an RMA page keeps the
 * administrator's menu, and so does anyone granted a page in another portal.
 */
export default async function AppShell({ session, children }: { session: SessionPayload; children: React.ReactNode }) {
  const destination = destinationForRoleName(session.role);
  const [user, access, announcement, missingMigrations] = await Promise.all([
    db.user.findUnique({ where: { id: session.userId }, select: { is_team_leader: true } }),
    accessFor(session.userId),
    // The latest release note: a pop-up after the login it asked for, and from the bell.
    loadAnnouncement(session.userId, requestNow()),
    // Only for those who can have the SQL run; everyone else could do nothing with it.
    isAdminRole(session.role) ? loadMissingMigrations() : null,
  ]);
  const role = session.role as Role;
  const sections = isRole(session.role) ? navFor(role, access.can) : [];
  const portal: Portal = destination.allowed ? destination.portal : "admin";

  return (
    <DashboardShell
      banner={missingMigrations && missingMigrations.length > 0 ? <MigrationBanner missing={missingMigrations} /> : undefined}
      role={portal}
      userName={session.name}
      userId={session.userId}
      isCoordinator={role === "Technician" && Boolean(user?.is_team_leader)}
      sections={sections}
      home={destination.allowed ? destination.dashboard : "/"}
      roleLabel={role === "Owner" ? "Owner" : undefined}
    >
      {announcement && <AnnouncementDialog announcement={announcement} />}
      {children}
    </DashboardShell>
  );
}
