import { Router } from "express"
import { proposalAuditContext, publicProposalAuditContext } from "../use-cases/venue-audit/proposal-audit";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { proposalVenue, requireResourceScope, requireVenueScope, venueQuery } from "../middleware/venue-membership";
import { listProposalFactory } from "../use-cases/proposal/list-proposal/factory-list-proposal";
import { deleteProposalByidFactory } from "../use-cases/proposal/delete-proposal/factory-delete-proposal";
import { getProposalByidFactory } from "../use-cases/proposal/get-proposal-by-id/factory-get-proposal-by-id";
import { getProposalPresentationFactory } from "../use-cases/proposal/get-proposal-presentation/factory-get-proposal-presentation";
import { reorderProposalImagesFactory } from "../use-cases/proposal/reorder-proposal-images/factory-reorder-proposal-images";
import { chooseProposalImageFactory } from "../use-cases/proposal/choose-proposal-image/factory-choose-proposal-image";
import { recalculatePublicProposalFactory } from "../use-cases/proposal/recalculate-public-proposal/factory-recalculate-public-proposal";
import { updatePublicProposalServicesFactory } from "../use-cases/proposal/update-public-proposal-services/factory-update-public-proposal-services";
import { updateProposalPerPersonFactory } from "../use-cases/proposal/update-proposal-per-person/factory-update-proposal-per-person";
import { createProposalPerPersonFactory } from "../use-cases/proposal/create-proposal-per-person/factory-create-proposal-per-person";
import { updateProposalPerDayFactory } from "../use-cases/proposal/update-proposal-per-day/factory-update-proposal-per-day";
import { updateProposalPersonalInfoFactory } from "../use-cases/proposal/update-personal-info-proposal/factory-update-proposal-personal-info";
import { createProposalPerDayFactory } from "../use-cases/proposal/create-proposal-per-day/factory-create-proposal-per-person";
import { replaceProposalIndicationsFactory } from "../use-cases/proposal/replace-proposal-indications/factory-replace-proposal-indications";
import { listProposalIndicationsFactory } from "../use-cases/proposal/list-proposal-indications/factory-list-proposal-indications";
import { quoteProposalFactory } from "../use-cases/proposal/quote-proposal/factory-quote-proposal";
import { AuthenticatedRequest } from "../types/authenticated-request";
import { handleErrors } from "../errors/error-handler";
import { acceptServiceRevision, publishServiceRevision, readServiceRevision, serviceRevisionInput } from "../use-cases/proposal/proposal-service-revision";
import { getPreparationContacts, getServicePreparation, postServicePreparationConfirm, putServicePreparation } from "../use-cases/proposal/prepare-event-services/http";
import { getProposalEventPendencies } from "../use-cases/event-pendencies/http";
import { managePoll, managePublicOptionPoll, readPoll, readPublicOptionPoll, votePoll, writePublicPollVote } from "../use-cases/proposal/proposal-option-polls";
import {
    chooseProposalOption, confirmPublicProposalOption, readProposalOptionEditor,
    readPublicProposalOptions, saveProposalOptions, writeProposalOptionEditor,
    previewPublicOptionAdjustment, proposalGeneralDetails, quoteOptionAdjustment, updateProposalGeneralDetails,
} from "../use-cases/proposal/proposal-options";


const proposalRoutes = Router()
proposalRoutes.get("/:proposalId/event-pendencies", ensureAuthenticate, getProposalEventPendencies);
const readProposal = ["VIEW_PROPOSAL_INFO", "VIEW_VENUE_PROPOSALS", "VIEW_VENUE_EVENTS", "VIEW_VENUE_CALENDAR"];
const editProposal = ["EDIT_PROPOSAL_INFO", "EDIT_VENUE_PROPOSALS"];
const updateProposalScope = requireResourceScope((req) => req.body.proposalId, proposalVenue, editProposal, (req) => req.body.data?.venueId);

proposalRoutes.get("/service-preparation/:proposalId", ensureAuthenticate, async (req, res) => {
    await getServicePreparation(req as AuthenticatedRequest, res);
});
proposalRoutes.get("/service-preparation/:proposalId/contacts", ensureAuthenticate, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    await getPreparationContacts(req as AuthenticatedRequest, res);
});

proposalRoutes.put("/service-preparation/:proposalId/:serviceId/dates/:dateEventId", ensureAuthenticate, async (req, res) => {
    await putServicePreparation(req as AuthenticatedRequest, res);
});

proposalRoutes.post("/service-preparation/:proposalId/:serviceId/confirm", ensureAuthenticate, async (req, res) => {
    await postServicePreparationConfirm(req as AuthenticatedRequest, res);
});

proposalRoutes.post("/service-revisions/:proposalId", ensureAuthenticate, proposalAuditContext, async (req, res) => {
    try {
        const data = await publishServiceRevision(req.params.proposalId, (req as AuthenticatedRequest).user.id, serviceRevisionInput.parse(req.body));
        res.status(201).json({ data });
    } catch (error) {
        const { statusCode, body } = handleErrors(error);
        res.status(statusCode).json(body);
    }
});

proposalRoutes.get("/presentation/:proposalId/service-revisions/:revisionId", async (req, res) => {
    try {
        res.set("Cache-Control", "no-store").json({ data: await readServiceRevision(req.params.proposalId, req.params.revisionId) });
    } catch (error) {
        const { statusCode, body } = handleErrors(error);
        res.status(statusCode).json(body);
    }
});

proposalRoutes.post("/presentation/:proposalId/service-revisions/:revisionId/accept", publicProposalAuditContext, async (req, res) => {
    try {
        await acceptServiceRevision(req.params.proposalId, req.params.revisionId);
        res.status(204).end();
    } catch (error) {
        const { statusCode, body } = handleErrors(error);
        res.status(statusCode).json(body);
    }
});

let pollRateWindow = 0;
const pollRequests = new Map<string, number>();
proposalRoutes.use(["/option-polls", "/presentation/:proposalId/options/poll", "/presentation/:proposalId/options/quote"], (req, res, next) => {
    const minute = Math.floor(Date.now() / 60_000);
    if (minute !== pollRateWindow) {
        pollRequests.clear();
        pollRateWindow = minute;
    }
    const address = req.ip ?? "unknown";
    const used = pollRequests.get(address) ?? 0;
    if (used >= 60 || (!pollRequests.has(address) && pollRequests.size >= 10_000)) {
        res.status(429).json({ message: "Aguarde antes de tentar novamente." });
        return;
    }
    pollRequests.set(address, used + 1);
    next();
});

proposalRoutes.post("/presentation/:proposalId/options/poll", publicProposalAuditContext, async (req, res) => {
    try {
        res.set("Cache-Control", "no-store").json({ data: await managePublicOptionPoll(req.params.proposalId, managePoll.parse(req.body)) });
    } catch (error) {
        const { statusCode, body } = handleErrors(error);
        res.status(statusCode).json(body);
    }
});

proposalRoutes.post("/option-polls/:pollId/read", async (req, res) => {
    try {
        res.set("Cache-Control", "no-store").json({ data: await readPublicOptionPoll(req.params.pollId, readPoll.parse(req.body).voter) });
    } catch (error) {
        const { statusCode, body } = handleErrors(error);
        res.status(statusCode).json(body);
    }
});

proposalRoutes.post("/option-polls/:pollId/vote", publicProposalAuditContext, async (req, res) => {
    try {
        res.set("Cache-Control", "no-store").json({ data: await writePublicPollVote(req.params.pollId, votePoll.parse(req.body)) });
    } catch (error) {
        const { statusCode, body } = handleErrors(error);
        res.status(statusCode).json(body);
    }
});

proposalRoutes.get("/options/:proposalId", ensureAuthenticate, async (req, res) => {
    try {
        res.json({ data: await readProposalOptionEditor(req.params.proposalId, (req as AuthenticatedRequest).user?.id) });
    } catch (error) {
        const { statusCode, body } = handleErrors(error);
        res.status(statusCode).json(body);
    }
});

proposalRoutes.put("/options/:proposalId", ensureAuthenticate, proposalAuditContext, async (req, res) => {
    try {
        res.json({ data: await writeProposalOptionEditor(
            req.params.proposalId, (req as AuthenticatedRequest).user?.id, saveProposalOptions.parse(req.body),
        ) });
    } catch (error) {
        const { statusCode, body } = handleErrors(error);
        res.status(statusCode).json(body);
    }
});

proposalRoutes.patch("/options/:proposalId/general-details", ensureAuthenticate, async (req, res) => {
    try {
        await updateProposalGeneralDetails(
            req.params.proposalId, (req as AuthenticatedRequest).user?.id, proposalGeneralDetails.parse(req.body),
        );
        res.status(204).end();
    } catch (error) {
        const { statusCode, body } = handleErrors(error);
        res.status(statusCode).json(body);
    }
});

proposalRoutes.get("/presentation/:proposalId/options", async (req, res) => {
    try {
        res.json({ data: await readPublicProposalOptions(req.params.proposalId) });
    } catch (error) {
        const { statusCode, body } = handleErrors(error);
        res.status(statusCode).json(body);
    }
});

proposalRoutes.post("/presentation/:proposalId/options/choose", publicProposalAuditContext, async (req, res) => {
    try {
        res.json({ data: await confirmPublicProposalOption(req.params.proposalId, chooseProposalOption.parse(req.body)) });
    } catch (error) {
        const { statusCode, body } = handleErrors(error);
        res.status(statusCode).json(body);
    }
});

proposalRoutes.post("/presentation/:proposalId/options/quote", async (req, res) => {
    try {
        res.json({ data: await previewPublicOptionAdjustment(req.params.proposalId, quoteOptionAdjustment.parse(req.body)) });
    } catch (error) {
        const { statusCode, body } = handleErrors(error);
        res.status(statusCode).json(body);
    }
});



// Register
proposalRoutes.post("/createPerPerson", proposalAuditContext, async (req, res) => {
    const controller = createProposalPerPersonFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})

proposalRoutes.post("/createPerDay", proposalAuditContext, async (req, res) => {
    const controller = createProposalPerDayFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})

// So calcula; nao grava. Autorizacao por espaco fica no use case.
proposalRoutes.post("/quote", ensureAuthenticate, async (req, res) => {
    const controller = quoteProposalFactory();
    await controller.handle(req as unknown as AuthenticatedRequest, res);
});

proposalRoutes.get("/byId/:proposalId", async (req, res) => {
    const controller = getProposalByidFactory();
    await controller.handle(req, res);
})

proposalRoutes.get("/private/:proposalId", ensureAuthenticate,
    requireResourceScope((req) => req.params.proposalId, proposalVenue, readProposal), async (req, res) => {
        await getProposalByidFactory().handle(req, res, true);
    });

// Gravacao autenticada. A leitura abaixo fica publica de proposito.
proposalRoutes.put("/indications/:proposalId", ensureAuthenticate, async (req, res) => {
    const controller = replaceProposalIndicationsFactory();
    await controller.handle(req, res);
});

proposalRoutes.get("/indications/:proposalId", async (req, res) => {
    const controller = listProposalIndicationsFactory();
    await controller.handle(req, res);
});

proposalRoutes.get("/presentation/:proposalId", async (req, res) => {
    const controller = getProposalPresentationFactory();
    await controller.handle(req, res);
})

proposalRoutes.put("/presentation/:proposalId/image-order", ensureAuthenticate, async (req, res) => {
    const controller = reorderProposalImagesFactory();
    await controller.handle(req, res);
});

proposalRoutes.put("/presentation/:proposalId/image-choice", ensureAuthenticate, async (req, res) => {
    const controller = chooseProposalImageFactory();
    await controller.handle(req, res);
});

// Publico de proposito: quem tem o link recalcula o proprio orcamento. Confirmado e corpo estreito ficam no use case.
proposalRoutes.put("/presentation/:proposalId/recalculate", publicProposalAuditContext, async (req, res) => {
    const controller = recalculatePublicProposalFactory();
    await controller.handle(req, res);
});

// Publico de proposito: quem tem o link marca os servicos deste orcamento. Obrigatorio e corpo estreito ficam no use case.
proposalRoutes.get("/presentation/:proposalId/services", async (req, res) => {
    const controller = updatePublicProposalServicesFactory();
    await controller.list(req, res);
});

proposalRoutes.put("/presentation/:proposalId/services", publicProposalAuditContext, async (req, res) => {
    const controller = updatePublicProposalServicesFactory();
    await controller.update(req, res);
});

proposalRoutes.put("/updatePerPerson", ensureAuthenticate, updateProposalScope, proposalAuditContext, async (req, res) => {
    const controller = updateProposalPerPersonFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
}) 

proposalRoutes.put("/updatePersonalInfo", async (req, res) => {
    const controller = updateProposalPersonalInfoFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
}) 

proposalRoutes.put("/updatePerDay", ensureAuthenticate, updateProposalScope, proposalAuditContext, async (req, res) => {
    const controller = updateProposalPerDayFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
}) 

proposalRoutes.get("/list?:venueId?/:name?/:month?/:year?/:approved?", ensureAuthenticate,
    requireVenueScope(venueQuery, ["VIEW_VENUE_PROPOSALS", "VIEW_VENUE_EVENTS", "VIEW_VENUE_INFO", "VIEW_VENUE_CALENDAR"]), async (req, res) => {
    const controller = listProposalFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})

proposalRoutes.delete("/delete/:proposalId", ensureAuthenticate,
    requireResourceScope((req) => req.params.proposalId, proposalVenue, editProposal), proposalAuditContext, async (req, res) => {
    const controller = deleteProposalByidFactory();  // Cria o controlador
    await controller.handle(req, res);         // Chama o método handle de forma assíncrona
})

export { proposalRoutes }
