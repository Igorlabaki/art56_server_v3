import { PrismaProposalRepository } from "../../../../repositories/in-prisma/proposal-in-prisma-repository";
import prismaClient from "../../../../services/prisma-client";
import { reportAuthorizerFactory } from "../report-authorizer-factory";
import { ReportController } from "../report-controller";
import { GetCommercialAnalysisReportUseCase } from "./use-case-get-commercial-analysis-report";

export const getCommercialAnalysisReportFactory = () =>
    new ReportController(
        new GetCommercialAnalysisReportUseCase(new PrismaProposalRepository(prismaClient), reportAuthorizerFactory()),
    );
