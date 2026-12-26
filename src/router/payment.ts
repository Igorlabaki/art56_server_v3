import { paymentReaders as viewPayments, paymentEditors as editPayments } from "../use-cases/venue/read-permissions";
import multer from "multer";
import { Router } from "express";
import { listPaymentFactory } from "../use-cases/payment/list-payment/factory-list-payment";
import { createPaymentFactory } from "../use-cases/payment/create-payment/factory-create-payment";
import { deletePaymentFactory } from "../use-cases/payment/delete-payment/factory-delete-payment";
import { updatePaymentFactory } from "../use-cases/payment/update-payment/factory-update-payment";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { proposalVenue, requireResourceScope, requireVenueScope, venueBody, venueQuery } from "../middleware/venue-membership";
import { accessActor, accessHandler, accessIdentifier } from "./venue-access";
import { venueAccessNotFound } from "../use-cases/venue-access/policy";
import prisma from "../services/prisma-client";
import { sendVenueFile } from "../services/venue-private-file";

const paymentRoutes = Router();
paymentRoutes.use(ensureAuthenticate);


async function paymentVenue(id: string) {
    const payment = await prisma.payment.findUnique({
        where: { id }, select: { venueId: true, proposal: { select: { venueId: true } } },
    });
    return payment?.venueId === payment?.proposal.venueId ? payment?.venueId : null;
}

// Configuração do Multer (memória)
const storage = multer.memoryStorage();
const upload = multer({ storage });

// Create
paymentRoutes.post("/create", upload.single("file"), requireResourceScope((req) => req.body.proposalId, proposalVenue, editPayments, venueBody), (req, res) => {
  req.body.userId = accessActor(req);
  const controller = createPaymentFactory();
  controller.handle(req, res);
});

// List
paymentRoutes.get("/list", (req, res, next) => {
    if (req.query.proposalId !== undefined) {
        return requireResourceScope((request) => request.query.proposalId, proposalVenue, viewPayments, venueQuery)(req, res, next);
    }
    return requireVenueScope(venueQuery, viewPayments)(req, res, next);
}, async (req, res) => {
    const controller = listPaymentFactory();  
    await controller.handle(req, res);       
})

paymentRoutes.get("/file/:paymentId", requireResourceScope((req) => req.params.paymentId, paymentVenue, viewPayments),
    accessHandler(async (req, res) => {
        const payment = await prisma.payment.findUnique({
            where: { id: String(req.params.paymentId) }, select: { imageUrl: true, venueId: true },
        });
        if (!payment) throw venueAccessNotFound();
        await sendVenueFile(res, payment.imageUrl, payment.venueId);
    }));

// Delete
paymentRoutes.delete("/delete/:paymentId", requireResourceScope((req) => req.params.paymentId, paymentVenue, editPayments), async (req, res) => {
    const controller = deletePaymentFactory();  
    await controller.handle(req, res);       
})

// Update
paymentRoutes.put("/update", upload.single("file"), requireResourceScope((req) => req.body.paymentId, paymentVenue, editPayments), accessHandler(async (req, res) => {
    const payment = await prisma.payment.findUnique({
        where: { id: accessIdentifier.parse(req.body.paymentId) }, select: { proposalId: true },
    });
    if (!payment || payment.proposalId !== req.body.proposalId) throw venueAccessNotFound();
    req.body.userId = accessActor(req);
    const controller = updatePaymentFactory();  
    await controller.handle(req, res);
}));


export { paymentRoutes };
