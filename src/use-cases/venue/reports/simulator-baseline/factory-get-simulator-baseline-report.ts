import { PrismaExpenseRepository } from "../../../../repositories/in-prisma/expense-in-prisma-repository";
import { PrismaProposalRepository } from "../../../../repositories/in-prisma/proposal-in-prisma-repository";
import { PrismaUserVenuePermissionRepository } from "../../../../repositories/in-prisma/user-venue-permission-in-prisma-repository";
import prismaClient from "../../../../services/prisma-client";
import { reportAuthorizerFactory } from "../report-authorizer-factory";
import { GetSimulatorBaselineReportController } from "./controller-get-simulator-baseline-report";
import { GetSimulatorBaselineReportUseCase } from "./use-case-get-simulator-baseline-report";

export const getSimulatorBaselineReportFactory = () =>
    new GetSimulatorBaselineReportController(
        new GetSimulatorBaselineReportUseCase(
            new PrismaProposalRepository(prismaClient),
            new PrismaExpenseRepository(prismaClient),
            {
                rentalCategories: (venueId: string) =>
                    prismaClient.venueRentalCategory.findMany({
                        where: { venueId, archivedAt: null },
                        select: { name: true, rateCents: true, unit: true, weekdays: true },
                    }),
            },
            reportAuthorizerFactory(),
            new PrismaUserVenuePermissionRepository(prismaClient),
        ),
    );
