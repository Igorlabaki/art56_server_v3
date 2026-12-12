import { NextFunction, Request, Response } from "express";
import multer from "multer";
import { handleErrors } from "../errors/error-handler";
import { HttpBadRequestError } from "../errors/errors-type/htttp-bad-request-error";

export const CONTACT_LOGO_MAX_BYTES = 5 * 1024 * 1024;
export const CONTACT_LOGO_SIZE_MESSAGE = "A logo é maior que 5 MB.";
export const CONTACT_LOGO_INVALID_MESSAGE = "A logo não é uma imagem.";

const LOGO_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

export function assertContactLogoFile(file: { size: number; mimetype: string }) {
    if (!LOGO_MIME_TYPES.has(file.mimetype)) {
        throw new HttpBadRequestError("A logo precisa ser uma imagem");
    }
    if (file.size > CONTACT_LOGO_MAX_BYTES) {
        throw new HttpBadRequestError(CONTACT_LOGO_SIZE_MESSAGE);
    }
}

const receiveFile = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: CONTACT_LOGO_MAX_BYTES },
}).single("file");

export function contactLogoUploadError(error: unknown): unknown {
    if (!(error instanceof multer.MulterError)) return error;
    if (error.code === "LIMIT_FILE_SIZE") return new HttpBadRequestError(CONTACT_LOGO_SIZE_MESSAGE);
    return new HttpBadRequestError(CONTACT_LOGO_INVALID_MESSAGE);
}

export function receiveContactLogo(req: Request, res: Response, next: NextFunction) {
    receiveFile(req, res, (error?: unknown) => {
        if (!error) return next();
        const response = handleErrors(contactLogoUploadError(error));
        res.status(response.statusCode).json(response.body);
    });
}

export function contactLogoKey(imageUrl: string, bucket: string | undefined) {
    if (!bucket || !imageUrl.includes(`${bucket}.s3.`)) return null;
    const marker = ".amazonaws.com/";
    const index = imageUrl.indexOf(marker);
    if (index < 0) return null;
    const key = imageUrl.slice(index + marker.length);
    if (!key.startsWith("contact-logo/")) return null;
    return key;
}

export function readContactBody(body: unknown) {
    if (body && typeof body === "object" && "payload" in body && typeof (body as { payload?: unknown }).payload === "string") {
        return JSON.parse((body as { payload: string }).payload);
    }
    return body;
}

export function readRemoveLogo(body: unknown) {
    const source = readContactBody(body);
    if (!source || typeof source !== "object" || !("data" in source)) return false;
    const data = (source as { data?: unknown }).data;
    if (!data || typeof data !== "object") return false;
    const flag = (data as { removeLogo?: unknown }).removeLogo;
    return flag === true || flag === "true";
}
