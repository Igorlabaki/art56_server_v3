import { describe, expect, it, vi } from "vitest";
import { buildTeamReport, buildTeamUserDates, readTeamAssignments, teamReportRange, type TeamAssignment } from "./team-report";

const reception = { serviceId: "reception", name: "Recepção" };
const buffet = { serviceId: "buffet", name: "Buffet" };

function assignment(service: TeamAssignment["service"], overrides: Partial<TeamAssignment> = {}): TeamAssignment {
    return {
        userId: "ana", userName: "Ana", dateEventId: "party", startDate: new Date("2026-12-19T14:00:00Z"),
        title: "Festa", service, eventServiceName: service.name, ...overrides,
    };
}

describe("relatório da equipe", () => {
    it("conta dias distintos por usuário, serviços por data e alocações de segunda a domingo", () => {
        const assignments = [
            assignment(reception), assignment(buffet),
            assignment(reception, { dateEventId: "dinner", title: "Jantar", startDate: new Date("2026-12-19T19:00:00Z") }),
            assignment(buffet, { userId: "bruno", userName: "Bruno" }),
        ];
        const report = buildTeamReport(assignments);

        expect(report.summary).toEqual({ users: 2, peopleDays: 2, assignments: 4, services: 2 });
        expect(report.weekdays).toEqual([0, 0, 0, 0, 0, 4, 0]);
        expect(report.rows[0]).toEqual({
            userName: "Ana", userId: "ana", scheduledDays: 1, assignments: 3, serviceCounts: { reception: 2, buffet: 1 },
        });

        const filtered = buildTeamReport(assignments, "reception");
        expect(filtered.availableServices).toEqual([buffet, reception]);
        expect(filtered.columns).toEqual([reception]);
        expect(filtered.summary).toEqual({ users: 1, peopleDays: 1, assignments: 2, services: 1 });
        expect(filtered.weekdays[5]).toBe(2);
        expect(buildTeamReport(assignments, "unknown").summary.assignments).toBe(0);
    });

    it("agrupa o histórico por evento e preserva o nome salvo na proposta", () => {
        const dates = buildTeamUserDates([
            assignment(reception, { eventServiceName: "Recepção personalizada" }), assignment(buffet),
            assignment(reception, { dateEventId: "dinner", title: "Jantar", startDate: new Date("2026-12-19T19:00:00Z") }),
        ]);
        expect(dates.map((date) => date.dateEventId)).toEqual(["dinner", "party"]);
        expect(dates[1]).toEqual({
            dateEventId: "party", day: "2026-12-19", title: "Festa",
            services: [buffet, { serviceId: "reception", name: "Recepção personalizada" }],
        });
    });

    it("usa a meia-noite de São Paulo para excluir hoje e corta dezembro antes de janeiro", () => {
        const beforeMidnight = new Date("2026-12-21T02:59:00Z");
        expect(teamReportRange({ year: 2026, month: 12 }, beforeMidnight)).toEqual({
            gte: new Date("2026-12-01T00:00:00Z"), lt: new Date("2026-12-20T00:00:00Z"),
        });
        const january = new Date("2027-01-02T18:00:00Z");
        const december = teamReportRange({ year: 2026, month: 12 }, january);
        expect(december.lt).toEqual(new Date("2027-01-01T00:00:00Z"));
        expect(new Date("2026-12-31T23:59:00Z") < december.lt).toBe(true);
        expect(teamReportRange({ year: 2026 }, january).gte).toEqual(new Date("2026-01-01T00:00:00Z"));
    });

    it("descarta escala de outra data/proposta, serviço desvinculado e vínculo órfão, sem duplicar linhas comerciais", async () => {
        const scale = {
            dateEventId: "party", proposalId: "proposal", serviceId: "reception",
            contacts: [{ contact: { linkedUserId: "ana" } }, { contact: { linkedUserId: "orphan" } }],
        };
        const line = { proposalId: "proposal", serviceId: "reception", serviceName: "Recepção da festa", service: { name: "Recepção" } };
        const db = {
            dateEvent: { findMany: vi.fn().mockResolvedValue([{ id: "party", proposalId: "proposal", title: "Festa", startDate: new Date("2026-12-19T14:00:00Z") }]) },
            eventServiceScale: { findMany: vi.fn().mockResolvedValue([
                scale, { ...scale, dateEventId: "other-date" }, { ...scale, proposalId: "other-proposal" }, { ...scale, serviceId: "removed" },
            ]) },
            proposalService: { findMany: vi.fn().mockResolvedValue([line, { ...line, serviceName: "Segunda linha" }]) },
            user: { findMany: vi.fn().mockResolvedValue([{ id: "ana", username: "Ana" }]) },
        };
        const assignments = await readTeamAssignments(
            db as unknown as Parameters<typeof readTeamAssignments>[0],
            { venueId: "space", year: 2026, month: 12 }, undefined, new Date("2026-12-21T15:00:00Z"),
        );
        expect(assignments).toEqual([assignment(reception, { eventServiceName: "Recepção da festa" })]);
        expect(db.eventServiceScale.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                venueId: "space", activeKey: { not: null }, endedAt: null, confirmedAt: { not: null },
                contacts: { some: { contact: { venueId: "space", type: "TEAM_MEMBER", linkedUserId: { not: null } } } },
            }),
        }));
        expect(db.dateEvent.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ venueId: "space", proposal: { venueId: "space", approved: true } }),
        }));
        expect(db.proposalService.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ service: { venueId: "space" } }),
        }));
    });
});
