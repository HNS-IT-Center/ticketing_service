"use client";

import { useEffect, useRef, useState } from "react";
import { Megaphone } from "lucide-react";
import { markAnnouncementReadAction } from "@/app/actions/announcements";
import { OPEN_ANNOUNCEMENT_EVENT } from "@/lib/announcements/body";
import type { ShownAnnouncement } from "@/lib/announcements/load";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/**
 * The latest release note. Opens by itself until it is acknowledged — which
 * is right after the login that a release asks everyone to make — and again
 * from its notification in the bell (OPEN_ANNOUNCEMENT_EVENT).
 */
export default function AnnouncementDialog({ announcement }: { announcement: ShownAnnouncement }) {
  const [open, setOpen] = useState(announcement.unread);
  const acknowledged = useRef(!announcement.unread);

  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(OPEN_ANNOUNCEMENT_EVENT, show);
    return () => window.removeEventListener(OPEN_ANNOUNCEMENT_EVENT, show);
  }, []);

  const close = () => {
    setOpen(false);
    if (acknowledged.current) return;
    acknowledged.current = true;
    // Closed in any way counts as read; a failed save only means it opens again next time.
    markAnnouncementReadAction(announcement.id).catch(() => {
      acknowledged.current = false;
    });
  };

  const date = new Date(announcement.createdAt).toLocaleDateString("id-ID", { day: "numeric", month: "long", year: "numeric" });

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
      <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-start gap-2 pr-8 text-lg font-semibold">
            <Megaphone aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-primary" />
            {announcement.title}
          </DialogTitle>
          <DialogDescription>Pembaruan aplikasi · {date}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3 text-sm leading-relaxed text-foreground">
          {announcement.blocks.map((b, i) =>
            b.kind === "heading" ? (
              <h3 key={i} className="mt-1 text-[0.9375rem] font-semibold text-foreground">
                {b.text}
              </h3>
            ) : b.kind === "list" ? (
              <ul key={i} className="flex list-disc flex-col gap-1.5 pl-5">
                {b.items.map((item, j) => (
                  <li key={j}>{item}</li>
                ))}
              </ul>
            ) : (
              <p key={i} className="text-muted-foreground">
                {b.text}
              </p>
            ),
          )}
        </div>
        <DialogFooter>
          <Button type="button" size="lg" onClick={close} className="w-full sm:w-auto">
            Saya mengerti
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
