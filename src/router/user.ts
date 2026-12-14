import multer from "multer";
import { Router } from "express"
import { ensureAuthenticate } from "../middleware/ensureAuthenticate";
import { updateUserFactory } from "../use-cases/user/update/factory-update-user";
import { listUserFactory } from "../use-cases/user/list-user/factory-list-user";
import { deleteUserFactory } from "../use-cases/user/delete-user/factory-delete-user";
import { getByIdUserFactory } from "../use-cases/user/get-by-id/factory-get-by-id-user";
import { createNewUserFactory } from "../use-cases/user/create-new-user/factory-create-new-user-text";
import { updateUserPasswordFactory } from "../use-cases/user/update-password/factory-update-user-password";
import { getByEmailUserFactory } from "../use-cases/user/get-by-email/factory-get-by-email-user";
import { accessActor, accessHandler } from "./venue-access";
import { EDIT_ORG_PERMISSIONS, MANAGE_VENUE_ACCESS, insufficientVenuePermission, venuePermissions } from "../use-cases/venue-access/policy";
import prisma from "../services/prisma-client";


const userRoutes = Router()

const storage = multer.memoryStorage();
const upload = multer({ storage });

userRoutes.use(ensureAuthenticate)

// Register
userRoutes.put("/update", upload.single("file"), accessHandler(async (req, res) => {
    if (req.body.userId !== accessActor(req)) throw insufficientVenuePermission();
    const controller = updateUserFactory();
    await controller.handle(req, res);
}));

userRoutes.put("/updatePassword", async (req, res) => {
    const controller = updateUserPasswordFactory();
    await controller.handle(req, res);
});

// Register
userRoutes.post("/createNewUser", (req, res) => {
    const controller = createNewUserFactory();
    controller.handle(req, res);
});

// Register
userRoutes.get("/getById?:userId?", (req, res) => {
    const controller = getByIdUserFactory();
    controller.handle(req, res);
});

// Register
userRoutes.get("/getByEmail?:email?", (req, res) => {
    const controller = getByEmailUserFactory();
    controller.handle(req, res);
});

// Register
userRoutes.delete("/delete/:userId", accessHandler(async (req, res) => {
    const actor = accessActor(req);
    if (req.params.userId !== actor) throw insufficientVenuePermission();
    const memberships = await prisma.userOrganization.findMany({
        where: { userId: actor },
        select: {
            userOrganizationPermission: { select: { permissions: true } },
            userVenuePermissions: { select: { permissions: true } },
        },
    });
    if (memberships.some(({ userOrganizationPermission, userVenuePermissions }) =>
        venuePermissions(userOrganizationPermission?.permissions).has(EDIT_ORG_PERMISSIONS)
        || userVenuePermissions.some(({ permissions }) => venuePermissions(permissions).has(MANAGE_VENUE_ACCESS)))) {
        throw insufficientVenuePermission();
    }
    const controller = deleteUserFactory();
    await controller.handle(req, res);
}));

// Register
userRoutes.get("/list?:organizationId?/:email?", (req, res) => {
    const controller = listUserFactory();
    controller.handle(req, res);
});

export { userRoutes }
