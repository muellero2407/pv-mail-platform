import { describe, expect, it } from "vitest";
import { ADMIN_ROLE, DEFAULT_ROLES, hasPermission, normalizeRoleDef, normalizeRoles, resolveRole, roleGrants, roleIdFromName } from "../src/roles.js";

describe("Rollen", () => {
  it("Bearbeiten schließt Ansehen ein, Unsichtbar gibt nichts", () => {
    const sales = DEFAULT_ROLES.find((r) => r.id === "sales")!;
    const g = roleGrants(sales);
    expect(g).toContain("contacts:view");
    expect(g).toContain("contacts:edit");
    expect(g).not.toContain("newsletter:view");
    expect(hasPermission(g, ["newsletter:view", "contacts:view"])).toBe(true);
    expect(roleGrants(ADMIN_ROLE)).toContain("users");
  });

  it("prüft gespeicherte Rollen streng", () => {
    expect(normalizeRoleDef({ id: "admin", name: "X" })).toBeNull();
    expect(normalizeRoleDef({ id: "x y", name: "X" })).toBeNull();
    const r = normalizeRoleDef({ id: "innen", name: "  Innen  ", areas: { contacts: "edit", leads: "irgendwas" }, extras: ["delete", "fliegen"] })!;
    expect(r.name).toBe("Innen");
    expect(r.areas.contacts).toBe("edit");
    expect(r.areas.leads).toBe("none");
    expect(r.extras).toEqual(["delete"]);
    expect(normalizeRoles(null).map((x) => x.id)).toEqual(["marketing", "sales", "viewer"]);
    expect(normalizeRoles({ items: [] })).toEqual([]);
    expect(resolveRole("admin", [])).toBe(ADMIN_ROLE);
    expect(resolveRole("weg", [])).toBeNull();
  });

  it("vergibt lesbare, eindeutige IDs", () => {
    expect(roleIdFromName("Büro & Planung", [])).toBe("buero-planung");
    expect(roleIdFromName("Vertrieb", ["vertrieb"])).toBe("vertrieb-2");
    expect(roleIdFromName("Admin", [])).toBe("admin-2");
  });
});
