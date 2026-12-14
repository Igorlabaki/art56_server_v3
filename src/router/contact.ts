import { Router } from "express";
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { requireResourceScope, requireVenueScope, venueQuery } from "../middleware/venue-membership";
import prisma from "../services/prisma-client";
import { readContactBody, receiveContactLogo } from "../functions/contact-logo";
import { createContactFactory } from "../use-cases/contact/create-contact/factory-create-contact";
import { deleteContactFactory } from "../use-cases/contact/delete-contact/factory-delete-contact";
import { listContactFactory } from "../use-cases/contact/list-contact/factory-list-contact";
import { updateContactFactory } from "../use-cases/contact/update-contact/factory-update-contact";


const contactRoutes = Router();
const editContacts = ["EDIT_VENUE_CONTACTS"];

async function contactVenue(id: string) {
    return (await prisma.contact.findUnique({ where: { id }, select: { venueId: true } }))?.venueId;
}

// Create
contactRoutes.post("/create", receiveContactLogo, async (req, res) => {
    const controller = createContactFactory();  
    await controller.handle(req, res);       
})

// List
contactRoutes.get("/list/:venueId?/:name?/:type?", ensureAuthenticate, requireVenueScope(venueQuery, ["VIEW_VENUE_CONTACTS", ...editContacts]), async (req, res) => {
    const controller = listContactFactory();  
    await controller.handle(req, res);       
})

// Delete
contactRoutes.delete("/delete/:contactId", ensureAuthenticate, requireResourceScope((req) => req.params.contactId, contactVenue, editContacts), async (req, res) => {
    const controller = deleteContactFactory();  
    await controller.handle(req, res);       
})

// Update
contactRoutes.put("/update", ensureAuthenticate, receiveContactLogo, requireResourceScope((req) => readContactBody(req.body)?.contactId, contactVenue, editContacts), async (req, res) => {
    const controller = updateContactFactory();  
    await controller.handle(req, res);       
})

/* 
// Get By Id
contactRoutes.get("/getById/:contactId", getContactByIdFactory().handle);
//
// Get By Name
contactRoutes.get("/getByArea/:area", getContactByAreaFactory().handle);
//
*/

export { contactRoutes };
