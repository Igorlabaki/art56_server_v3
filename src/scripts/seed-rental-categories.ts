import prisma from "../services/prisma-client";
import { addRentalCategory, ALL_WEEKDAYS } from "../use-cases/venue/rental-categories";

async function main() {
    const [ar756Id, guaecaId, extra] = process.argv.slice(2);
    if (!ar756Id || !guaecaId || extra || ar756Id === guaecaId) {
        throw new Error("Informe, em ordem, os IDs verificados da AR756 e da Guaecá House.");
    }
    const seeds = [
        { id: ar756Id, name: "Eventos", type: "EVENT" as const, stay: false, venueName: "ar756" },
        { id: guaecaId, name: "Estadia", type: "OVERNIGHT" as const, stay: true, venueName: "guaecahouse" },
    ];
    const venues = await Promise.all(seeds.map(async (seed) => {
        const venue = await prisma.venue.findUniqueOrThrow({ where: { id: seed.id } });
        const name = venue.name.normalize("NFD").replace(/[^a-z0-9]/gi, "").toLowerCase();
        if (name !== seed.venueName || venue.hasOvernightStay !== seed.stay) {
            throw new Error(`O espaço informado para ${seed.name} não corresponde à configuração esperada.`);
        }
        return { venue, seed };
    }));
    for (const { venue, seed } of venues) {
        await addRentalCategory(venue.id, {
            name: seed.name, proposalType: seed.type, unit: venue.pricingModel, stay: seed.stay,
            rateCents: 0, minimumCents: null, minimumMinutes: null, weekdays: ALL_WEEKDAYS, useCurrentPricing: true,
        }, `initial-rental-${venue.id}`);
    }
}

main().catch((error) => {
    console.error(error instanceof Error ? error.message : "Falha ao cadastrar as categorias iniciais.");
    process.exitCode = 1;
}).finally(() => prisma.$disconnect());
