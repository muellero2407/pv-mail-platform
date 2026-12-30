import { useEffect, useState } from "react";
import { normalizeUserPrefs, type UserPrefs } from "@pv/shared";
import { request } from "./api";

let cache: Promise<UserPrefs> | null = null;

/** Eigene Einstellungen (einmal je Sitzung geladen; nach Änderung in „Meine Benachrichtigungen“ aktualisiert). */
export function loadMyPrefs(): Promise<UserPrefs> {
  cache ??= request<{ prefs: UserPrefs }>("/api/admin/me/preferences")
    .then((r) => normalizeUserPrefs(r.prefs))
    .catch(() => {
      cache = null;
      return normalizeUserPrefs({});
    });
  return cache;
}

export function useMyPrefs(): UserPrefs | null {
  const [prefs, setPrefs] = useState<UserPrefs | null>(null);
  useEffect(() => {
    let alive = true;
    void loadMyPrefs().then((p) => alive && setPrefs(p));
    const onChange = (e: Event) => {
      const p = normalizeUserPrefs((e as CustomEvent).detail);
      cache = Promise.resolve(p);
      setPrefs(p);
    };
    window.addEventListener("pv-prefs-changed", onChange);
    return () => {
      alive = false;
      window.removeEventListener("pv-prefs-changed", onChange);
    };
  }, []);
  return prefs;
}
