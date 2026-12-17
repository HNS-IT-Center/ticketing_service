/**
 * A release note's body, as stored (Announcement.body): one line each, "## "
 * for a heading, "- " for a bullet, anything else a paragraph. Pure, so the
 * pop-up and its test read the same rule.
 */
export type AnnouncementBlock =
  | { kind: "heading"; text: string }
  | { kind: "list"; items: string[] }
  | { kind: "paragraph"; text: string };

export function parseAnnouncementBody(body: string): AnnouncementBlock[] {
  const blocks: AnnouncementBlock[] = [];
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("## ")) {
      blocks.push({ kind: "heading", text: line.slice(3).trim() });
    } else if (line.startsWith("- ")) {
      const last = blocks.at(-1);
      if (last?.kind === "list") last.items.push(line.slice(2).trim());
      else blocks.push({ kind: "list", items: [line.slice(2).trim()] });
    } else {
      blocks.push({ kind: "paragraph", text: line });
    }
  }
  return blocks;
}

/** A note older than this is no longer shown, read or not. */
export const ANNOUNCEMENT_SHOWN_DAYS = 60;

/** The window event the bell sends to open the latest note again. */
export const OPEN_ANNOUNCEMENT_EVENT = "hns:open-announcement";
