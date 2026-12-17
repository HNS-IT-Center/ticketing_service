"use server";

import { db } from "@/lib/db";
import { requireSession } from "@/lib/session";

/**
 * "Saya mengerti" on a release note: it stops opening by itself, and its bell
 * notification is marked read. Safe to call twice.
 */
export async function markAnnouncementReadAction(announcementId: string): Promise<{ ok: boolean }> {
  const session = await requireSession();
  if (typeof announcementId !== "string" || !announcementId) return { ok: false };
  const exists = await db.announcement.findUnique({ where: { id: announcementId }, select: { id: true } });
  if (!exists) return { ok: false };
  await db.announcementRead.upsert({
    where: { announcement_id_user_id: { announcement_id: announcementId, user_id: session.userId } },
    create: { announcement_id: announcementId, user_id: session.userId },
    update: {},
  });
  await db.notification.updateMany({
    where: { user_id: session.userId, type: "announcement", reference_id: announcementId, is_read: false },
    data: { is_read: true },
  });
  return { ok: true };
}
