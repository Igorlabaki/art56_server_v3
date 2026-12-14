import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { delegablePermissions } from "../venue-access/policy";
import { normalizeFunctionName, normalizeFunctionPermissions, venueFunctionKeys } from "./catalog";

const migration = readFileSync(
    new URL("../../../prisma/migrations/20261212180000_permission_function/migration.sql", import.meta.url),
    "utf8",
);
const schema = readFileSync(new URL("../../../prisma/schema.prisma", import.meta.url), "utf8");

describe("função de permissão", () => {
    it("recusa nome vazio e nome acima de 80", () => {
        expect(() => normalizeFunctionName("   ")).toThrow(/nome da função/);
        expect(() => normalizeFunctionName("a".repeat(81))).toThrow(/nome da função/);
    });

    it("o mesmo nome na organização cai na chave única", () => {
        expect(normalizeFunctionName("  Recepcao  ")).toBe("Recepcao");
        expect(normalizeFunctionName(" Recepcao ")).toBe(normalizeFunctionName("Recepcao"));
        expect(schema).toContain("@@unique([organizationId, name])");
        expect(migration).toContain("UNIQUE INDEX `permissionFunction_organizationId_name_key`(`organizationId`, `name`)");
    });

    it("recusa chave desconhecida e chave de organização", () => {
        expect(() => normalizeFunctionPermissions(["NOT_A_REAL_KEY"])).toThrow(/não pode ter/);
        expect(() => normalizeFunctionPermissions(["EDIT_ORG_PERMISSIONS"])).toThrow(/não pode ter/);
        expect(() => normalizeFunctionPermissions(["VIEW_ORG_INFO"])).toThrow(/não pode ter/);
        expect(() => normalizeFunctionPermissions([])).toThrow(/não pode ter/);
    });

    it("aceita chave de casa que o gestor local não delega", () => {
        expect(normalizeFunctionPermissions(["CONFIRM_PROPOSAL_ATTENDANCE_LIST", "VIEW_VENUE_CALENDAR"]))
            .toEqual(["CONFIRM_PROPOSAL_ATTENDANCE_LIST", "VIEW_VENUE_CALENDAR"]);
        for (const key of delegablePermissions) expect(venueFunctionKeys.has(key)).toBe(true);
    });

    it("a migration só cria a tabela", () => {
        expect(migration).toContain("CREATE TABLE `permissionFunction`");
        expect(migration).not.toMatch(/\bUPDATE\b/i);
        expect(migration).not.toMatch(/\bINSERT\b/i);
        expect(migration).not.toContain("userVenuePermission");
    });
});
