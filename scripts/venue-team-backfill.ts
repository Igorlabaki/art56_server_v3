import { readFile } from "node:fs/promises";
import { PrismaClient } from "@prisma/client";
import { applyTeamBackfill, previewTeamBackfill, teamBackfillPlan } from "../src/use-cases/venue-access/team-backfill";

async function main() {
    const [mode, venueId, planPath, confirmation] = process.argv.slice(2);
    const database = process.env.EVENTHUB_TEAM_DATABASE_URL;
    if (!database || new URL(database).protocol !== "mysql:" || !venueId || !["preview", "apply"].includes(mode)) {
        console.error("Forneça EVENTHUB_TEAM_DATABASE_URL e use preview <venueId> ou apply <venueId> <arquivo> --apply.");
        process.exitCode = 1;
        return;
    }
    const db = new PrismaClient({ datasourceUrl: database });
    try {
        if (mode === "preview") {
            console.log(JSON.stringify(await previewTeamBackfill(db, venueId), null, 2));
            return;
        }
        if (!planPath || confirmation !== "--apply") throw new Error("Informe o plano revisado e a opção --apply.");
        const plan = teamBackfillPlan.parse(JSON.parse(await readFile(planPath, "utf8")));
        if (plan.venueId !== venueId) throw new Error("O plano foi preparado para outra casa.");
        const result = await applyTeamBackfill(db, plan);
        console.log(JSON.stringify(result, null, 2));
        if (result.some(({ status }) => status === "pending")) process.exitCode = 1;
    } finally {
        await db.$disconnect();
    }
}

void main().catch((error: unknown) => {
    console.error("Não foi possível concluir o preenchimento da Equipe.", error instanceof Error ? error.name : "Erro");
    process.exitCode = 1;
});
