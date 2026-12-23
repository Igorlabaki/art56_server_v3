import { randomUUID } from "node:crypto";
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import type { Response } from "express";
import sharp from "sharp";
import { z } from "zod";
import { proposalPublicLookup } from "../../functions/proposal-public-key";
import { HttpBadRequestError } from "../../errors/errors-type/htttp-bad-request-error";
import { HttpResourceNotFoundError } from "../../errors/errors-type/http-resource-not-found-error";
import { handleErrors } from "../../errors/error-handler";
import { PrismaUserVenuePermissionRepository } from "../../repositories/in-prisma/user-venue-permission-in-prisma-repository";
import { PrismaVenueRepository } from "../../repositories/in-prisma/venue-in-prisma-repository";
import prisma from "../../services/prisma-client";
import { s3Client } from "../../services/upload-config-sw";
import type { AuthenticatedRequest } from "../../types/authenticated-request";
import { serviceGallerySchema } from "../../zod/services/service-menu-schema";
import { ServiceAuthorizer } from "./service-authorizer";
import { EDIT_PROPOSAL_DENIAL, ProposalQuoteAuthorizer } from "../proposal/proposal-quote-authorizer";

export const ARTWORK_MAX_BYTES = 4_000_000;
const venues = new PrismaVenueRepository(prisma);
const permissions = new PrismaUserVenuePermissionRepository(prisma);
const authorizer = new ServiceAuthorizer(venues, permissions);
const proposalAuthorizer = new ProposalQuoteAuthorizer(venues, permissions);

async function authorizeArtworkEditor(req: AuthenticatedRequest, venueId: string) {
    const proposalId = req.query.proposalId;
    if (typeof proposalId === "string") {
        const proposal = await prisma.proposal.findFirst({ where: { id: proposalId, venueId }, select: { id: true } });
        if (!proposal) throw new HttpResourceNotFoundError("Orçamento");
        await proposalAuthorizer.assert(req.user?.id, venueId, EDIT_PROPOSAL_DENIAL, ["EDIT_VENUE_PROPOSALS", "EDIT_VENUE_INFO"]);
        return;
    }
    await authorizer.assert(req.user?.id, venueId);
}

export async function uploadServiceArtwork(req: AuthenticatedRequest, res: Response) {
    try {
        const { venueId } = req.params;
        await authorizeArtworkEditor(req, venueId);
        const file = req.file;
        if (!file?.size || file.size > ARTWORK_MAX_BYTES) {
            throw new HttpBadRequestError("Escolha uma imagem ou um PDF de até 4 MB.");
        }
        const isPdf = file.mimetype === "application/pdf" && file.buffer.subarray(0, 5).toString() === "%PDF-";
        let body = file.buffer;
        if (!isPdf) {
            try {
                body = await sharp(body, { limitInputPixels: 30_000_000 }).resize({ width: 1800, withoutEnlargement: true }).webp().toBuffer();
            } catch {
                throw new HttpBadRequestError("O arquivo precisa ser uma imagem válida ou um PDF.");
            }
        }
        const mimeType = isPdf ? "application/pdf" : "image/webp";
        const objectKey = `service-artwork/${randomUUID()}`;
        await s3Client.send(new PutObjectCommand({
            Bucket: process.env.AWS_BUCKET_NAME, Key: objectKey, Body: body, ContentType: mimeType,
        }));
        const uploadContext = typeof req.query.proposalId === "string" ? req.query.proposalId : "catalog";
        const artwork = await prisma.serviceArtwork.create({ data: { objectKey, venueId, mimeType, uploadContext } }).catch(async (error: unknown) => {
            await s3Client.send(new DeleteObjectCommand({ Bucket: process.env.AWS_BUCKET_NAME, Key: objectKey })).catch(() => undefined);
            throw error;
        });
        res.status(201).json({ id: artwork.id, mimeType, caption: "", isPublic: false });
    } catch (error) {
        const response = handleErrors(error);
        res.status(response.statusCode).json(response.body);
    }
}

function galleryContains(gallery: unknown, id: string) {
    const parsed = serviceGallerySchema.safeParse(gallery);
    return parsed.success && parsed.data.some((entry) => entry.id === id && entry.isPublic);
}

const snapshotGalleries = z.object({ services: z.array(z.object({ gallery: z.unknown().optional() })) });

async function proposalContainsArtwork(key: string, venueId: string, id: string, revisionId?: string) {
    const lookup = proposalPublicLookup(key);
    if (!lookup) return false;
    const proposal = await prisma.proposal.findFirst({
        where: { venueId, ...(lookup.kind === "id" ? { id: lookup.id } : { publicCode: lookup.code }) },
        select: {
            id: true,
            proposalServices: { select: { gallery: true } },
            optionSet: { select: { published: true, selectedOptionId: true } },
            optionAcceptances: { select: { snapshot: true }, orderBy: { revision: "desc" }, take: 1 },
        },
    });
    if (!proposal) return false;
    if (revisionId) {
        const revision = await prisma.proposalServiceRevision.findFirst({
            where: { id: revisionId, proposalId: proposal.id }, select: { next: true },
        });
        const result = z.object({ serviceLines: z.array(z.object({ gallery: z.unknown().optional() })) }).safeParse(revision?.next);
        return result.success && result.data.serviceLines.some((line) => galleryContains(line.gallery, id));
    }
    if (proposal.proposalServices.some((line) => galleryContains(line.gallery, id))) return true;
    if (!proposal.optionSet?.published) return proposal.proposalServices.some((line) => galleryContains(line.gallery, id));
    const published = proposal.optionSet.published;
    const revisions = proposal.optionSet.selectedOptionId
        ? proposal.optionAcceptances.map(({ snapshot }) => snapshot)
        : Array.isArray(published) ? published : [];
    return revisions.some((revision) => {
        const parsed = snapshotGalleries.safeParse(revision);
        return parsed.success && parsed.data.services.some((line) => galleryContains(line.gallery, id));
    });
}

export async function readServiceArtwork(venueKey: string, id: string, proposalKey: string | undefined, revisionId: string | undefined, res: Response) {
    try {
        const venueId = proposalKey ? venueKey : (await venues.getPublicPresentation(venueKey))?.id;
        if (!venueId) throw new HttpResourceNotFoundError("Espaço");
        const artwork = await prisma.serviceArtwork.findFirst({ where: { id, venueId } });
        const services = artwork && !proposalKey ? await prisma.service.findMany({
            where: { venueId, archivedAt: null }, select: { gallery: true },
        }) : [];
        const published = artwork && (proposalKey
            ? await proposalContainsArtwork(proposalKey, venueId, id, revisionId)
            : services.some(({ gallery }) => galleryContains(gallery, id)));
        if (!artwork || !published) throw new HttpResourceNotFoundError("Arte do cardápio");
        await sendArtwork(artwork, res);
    } catch (error) {
        const response = handleErrors(error);
        res.status(response.statusCode).json(response.body);
    }
}

export async function previewServiceArtwork(req: AuthenticatedRequest, res: Response) {
    try {
        const { venueId, id } = req.params;
        await authorizeArtworkEditor(req, venueId);
        const proposalId = typeof req.query.proposalId === "string" ? req.query.proposalId : undefined;
        const artwork = await prisma.serviceArtwork.findFirst({
            where: {
                id, venueId, deletingAt: null,
                OR: [{ uploadContext: null }, { uploadContext: "catalog" }, ...(proposalId ? [{ uploadContext: proposalId }] : [])],
            },
        });
        if (!artwork) throw new HttpResourceNotFoundError("Arte do cardápio");
        await sendArtwork(artwork, res);
    } catch (error) {
        const response = handleErrors(error);
        res.status(response.statusCode).json(response.body);
    }
}

async function sendArtwork(artwork: { objectKey: string; mimeType: string }, res: Response) {
    const result = await s3Client.send(new GetObjectCommand({
        Bucket: process.env.AWS_BUCKET_NAME, Key: artwork.objectKey,
    }));
    const body = await result.Body?.transformToByteArray();
    if (!body) throw new HttpResourceNotFoundError("Arte do cardápio");
    res.setHeader("Content-Type", artwork.mimeType);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    if (artwork.mimeType === "application/pdf") res.setHeader("Content-Disposition", "attachment; filename=cardapio.pdf");
    res.send(Buffer.from(body));
}
