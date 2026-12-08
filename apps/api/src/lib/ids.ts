import { monotonicFactory } from "ulidx";

const ulid = monotonicFactory();

/** Neue ULID (zeitlich sortierbar). */
export function newId(): string {
  return ulid();
}
