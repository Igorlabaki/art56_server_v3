import { Router } from "express";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { proposalVenue, requireResourceScope, venueBody } from "../middleware/venue-membership";
import { accessActor } from "./venue-access";
import { sendProposalEmailFactory } from "../use-cases/email/send-proposal-to-email/factory-send-proposal-to-email";
import { sendContractEmailFactory } from "../use-cases/email/send-contratct-to-email-case/factory-send-contract-to-email";

const emailRoutes = Router();
emailRoutes.use(ensureAuthenticate);

// Create


emailRoutes.post("/contract", requireResourceScope((req) => req.body.proposal?.proposalId, proposalVenue, ["SEND_PROPOSAL_DOCUMENTS"], venueBody), async (req, res) => {
    req.body.userId = accessActor(req);
    const controller = sendContractEmailFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})
emailRoutes.post("/proposal", requireResourceScope((req) => req.body.proposal?.proposalId, proposalVenue, ["SEND_PROPOSAL_INFO"], venueBody), async (req, res) => {
    req.body.userId = accessActor(req);
    const controller = sendProposalEmailFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})
/* dd */

export { emailRoutes };
