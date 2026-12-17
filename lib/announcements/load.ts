import "server-only";
import { db } from "@/lib/db";
import { ANNOUNCEMENT_SHOWN_DAYS, parseAnnouncementBody, type AnnouncementBlock } from "./body";

export type ShownAnnouncement = {
  id: string;
  title: string;
  blocks: AnnouncementBlock[];
  createdAt: string;
  /** Not yet acknowledged by this person: the pop-up opens by itself. */
  unread: boolean;
};

/**
 * The newest release note of the last ANNOUNCEMENT_SHOWN_DAYS days, with
 * whether this person has acknowledged it. One query; null when there is none.
 */
export async function loadAnnouncement(userId: string, now: number): Promise<ShownAnnouncement | null> {
  const since = new Date(now - ANNOUNCEMENT_SHOWN_DAYS * 24 * 60 * 60 * 1000);
  const a = await db.announcement.findFirst({
    where: { created_at: { gte: since } },
    orderBy: { created_at: "desc" },
    select: {
      id: true,
      title: true,
      body: true,
      created_at: true,
      reads: { where: { user_id: userId }, select: { user_id: true } },
    },
  });
  if (!a) return null;
  return {
    id: a.id,
    title: a.title,
    blocks: parseAnnouncementBody(a.body),
    createdAt: a.created_at.toISOString(),
    unread: a.reads.length === 0,
  };
}
