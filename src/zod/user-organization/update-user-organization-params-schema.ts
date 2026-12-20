import { z } from "zod";

export const updateUserOrganizationSchema = z.object({
    userOrganizationId: z.string(),
    venuesPermissions: z.array(
        z.object({
            venueId: z.string(),
            team: z.unknown().optional(),
            permissions: z.array(
                z.string()
            ),
        })
    ),
});

export type UpdateUserOrganizationRequestParams = z.infer<typeof updateUserOrganizationSchema>;













