import { describe, expect, it, vi } from "vitest";
import { ensureTeamContact, teamAccessStatus } from "./team";
import { teamBackfillPlan } from "./team-backfill";

describe("acesso exibido na Equipe", () => {
    it.each([
        [undefined, "NO_ACCESS"], ["VIEW_VENUE_INFO", "USER"], ["", "USER"],
        ["EDIT_ORG_PERMISSIONS", "USER"], ["VIEW_VENUE_INFO, MANAGE_VENUE_ACCESS", "ADMIN"],
    ])("classifica as permissões %s sem inferir papel", (permissions, expected) => {
        expect(teamAccessStatus(permissions)).toBe(expected);
    });
});

describe("vínculo de Equipe", () => {
    it("preserva o contato selecionado e limita a escrita à Equipe livre da casa", async () => {
        const contact = {
            findUnique: vi.fn().mockResolvedValue(null),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            findUniqueOrThrow: vi.fn().mockResolvedValue({ id: "equipe-1", name: "Ana" }),
        };
        await expect(ensureTeamContact({ contact } as never, "casa", "conta", "Ana da conta", { mode: "existing", contactId: "equipe-1" }))
            .resolves.toEqual({ id: "equipe-1", name: "Ana" });
        expect(contact.updateMany).toHaveBeenCalledWith({
            where: { id: "equipe-1", venueId: "casa", type: "TEAM_MEMBER", linkedUserId: null },
            data: { linkedUserId: "conta" },
        });
    });

    it("reutiliza o vínculo depois de revogar e rejeita outra ficha para a mesma conta", async () => {
        const contact = { findUnique: vi.fn().mockResolvedValue({ id: "equipe-1", name: "Ana", type: "TEAM_MEMBER" }) };
        await expect(ensureTeamContact({ contact } as never, "casa", "conta", "Ana")).resolves.toEqual({ id: "equipe-1", name: "Ana" });
        await expect(ensureTeamContact({ contact } as never, "casa", "conta", "Ana", { mode: "existing", contactId: "equipe-2" }))
            .rejects.toMatchObject({ code: "VENUE_TEAM_CONFLICT" });
    });

    it("exige a escolha antes de gravar e cria a ficha sem inventar telefone", async () => {
        const contact = { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn() };
        await expect(ensureTeamContact({ contact } as never, "casa", "conta", "Ana")).rejects.toMatchObject({ code: "VENUE_TEAM_REQUIRED" });
        expect(contact.create).not.toHaveBeenCalled();
        await ensureTeamContact({ contact } as never, "casa", "conta", "Ana", { mode: "create" });
        expect(contact.create.mock.calls[0][0].data).toEqual({ venueId: "casa", linkedUserId: "conta", name: "Ana", type: "TEAM_MEMBER" });
    });

    it("rejeita dois usuários que escolheram o mesmo contato no plano", () => {
        const team = { mode: "existing", contactId: "equipe-1" };
        expect(teamBackfillPlan.safeParse({
            venueId: "casa", decisions: [
                { userId: "conta-1", accessId: "acesso-1", revision: 0, team },
                { userId: "conta-2", accessId: "acesso-2", revision: 0, team },
            ],
        }).success).toBe(false);
    });
});
