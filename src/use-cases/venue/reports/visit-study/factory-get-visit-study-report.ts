import { PrismaDateEventRepository } from "../../../../repositories/in-prisma/date-event-in-prisma-repository";
import { PrismaProposalRepository } from "../../../../repositories/in-prisma/proposal-in-prisma-repository";
import prismaClient from "../../../../services/prisma-client";
import { reportAuthorizerFactory } from "../report-authorizer-factory";
import { ReportController } from "../report-controller";
import { GetVisitStudyReportUseCase } from "./use-case-get-visit-study-report";

export const getVisitStudyReportFactory = () =>
    new ReportController(
        new GetVisitStudyReportUseCase(
            new PrismaDateEventRepository(prismaClient),
            new PrismaProposalRepository(prismaClient),
            reportAuthorizerFactory(),
        ),
    );
