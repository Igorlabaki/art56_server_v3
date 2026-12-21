import { GetObjectCommand } from "@aws-sdk/client-s3";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Response } from "express";
import { s3Client } from "./upload-config-sw";
import { venueAccessNotFound } from "../use-cases/venue-access/policy";

export function venueFileKey(storedUrl: string, venueId?: string): string | null {
    const { AWS_BUCKET_NAME: bucket, AWS_REGION: region } = process.env;
    if (!bucket || !region) return null;
    try {
        const url = new URL(storedUrl);
        if (url.origin !== `https://${bucket}.s3.${region}.amazonaws.com` || url.username || url.password) return null;
        const key = decodeURIComponent(url.pathname.slice(1));
        if (!key || key.includes("\\") || key.split("/").some((segment) => /^\.{1,2}$/.test(segment))) return null;
        if (venueId && key.startsWith("private-venue-files/") && !key.startsWith(`private-venue-files/${venueId}/`)) return null;
        return key;
    } catch {
        return null;
    }
}

function documentationVersion(url: string | null | undefined) {
    const key = url && venueFileKey(url);
    return key ? createHash("sha256").update(JSON.stringify(key)).digest("hex") : undefined;
}

export function documentFilePath<T extends { id: string; imageUrl?: string | null }>(document: T) {
    return {
        ...document,
        ...("thumbnailUrl" in document ? { thumbnailUrl: null } : {}),
        imageUrl: document.imageUrl ? `/document/file/${encodeURIComponent(document.id)}` : document.imageUrl,
        documentationVersion: documentationVersion(document.imageUrl),
    };
}

export function paymentFilePath<T extends { id: string; imageUrl?: string | null }>(payment: T) {
    return {
        ...payment,
        imageUrl: payment.imageUrl ? `/payment/file/${encodeURIComponent(payment.id)}` : payment.imageUrl,
        documentationVersion: documentationVersion(payment.imageUrl),
    };
}

const previewTypes = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "application/pdf"]);

export async function sendVenueFile(res: Response, storedUrl: string | null | undefined, venueId: string) {
    const key = storedUrl ? venueFileKey(storedUrl, venueId) : null;
    if (!key) throw venueAccessNotFound();
    const file = await s3Client.send(new GetObjectCommand({ Bucket: process.env.AWS_BUCKET_NAME, Key: key }));
    if (!(file.Body instanceof Readable)) throw venueAccessNotFound();
    const supported = file.ContentType && previewTypes.has(file.ContentType);
    res.setHeader("Content-Type", supported ? file.ContentType! : "application/octet-stream");
    res.setHeader("Content-Disposition", "attachment");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");
    if (file.ContentLength !== undefined) res.setHeader("Content-Length", file.ContentLength);
    await pipeline(file.Body, res);
}
