/**
 * The shape of a ticket code (owner, 2026-12-26), from 1 January 2027 WIB:
 *
 *   NGH-01-150127-0012
 *   store, kind of work, day (DDMMYY, WIB), the store's number that year
 *
 * One number runs per store through the whole year, whatever the kind of work,
 * so "NGH nomor 12" is one ticket. A new month changes only the date; a new
 * year starts the number again. Codes given before then (NGH-000457) stay.
 *
 * Pure: the clock is passed in. Numbers are handed out by lib/ticket-code.ts.
 */
import type { TicketType } from "@prisma/client";

const WIB_OFFSET_MS = 7 * 3_600_000;

/** Midnight WIB, 1 January 2027: codes given from here on have the new shape. */
export const NEW_CODE_FROM = new Date("2027-01-01T00:00:00+07:00");

export function usesNewCode(at: Date): boolean {
  return at.getTime() >= NEW_CODE_FROM.getTime();
}

/**
 * The two digits of a kind of work. Printed on tickets and sent to customers,
 * so a number never changes meaning: a new kind takes the next one (06).
 */
export function ticketTypeCode(type: TicketType): string {
  switch (type) {
    case "pc_build":
      return "01";
    case "service":
      return "02";
    case "warranty_claim":
      return "03";
    case "cleaning":
      return "04";
    case "upgrade":
      return "05";
    default: {
      const _exhaustive: never = type;
      return _exhaustive;
    }
  }
}

function wibParts(at: Date): { year: number; ddmmyy: string } {
  const [y, m, d] = new Date(at.getTime() + WIB_OFFSET_MS).toISOString().slice(0, 10).split("-");
  return { year: Number(y), ddmmyy: `${d}${m}${y.slice(2)}` };
}

/** The year a number belongs to, in WIB. */
export function codeYear(at: Date): number {
  return wibParts(at).year;
}

/** The code for the store's `number` of that year. Past 9999 it simply grows a digit. */
export function formatTicketCode(storeCode: string, type: TicketType, at: Date, number: number): string {
  return `${storeCode}-${ticketTypeCode(type)}-${wibParts(at).ddmmyy}-${String(number).padStart(4, "0")}`;
}

const NEW_CODE = /^(.+)-\d{2}-(\d{2})(\d{2})(\d{2})-(\d{4,})$/;

/**
 * Text to sort codes by: old codes first in their own order, then the new ones
 * by day and number. Sorted as plain text, the new codes would group by kind
 * of work and then by day of the month.
 */
export function ticketCodeSortKey(code: string): string {
  const m = NEW_CODE.exec(code);
  return m ? `1-${m[4]}${m[3]}${m[2]}-${m[5].padStart(8, "0")}-${m[1]}` : `0-${code}`;
}
