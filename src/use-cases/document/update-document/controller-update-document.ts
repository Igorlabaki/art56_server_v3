import { Request, Response } from "express"
import { handleErrors } from "../../../errors/error-handler";
import { UpdateDocumentUseCase } from "./use-case-update-document";
import { updateDocumentSchema } from "../../../zod/document/update-document-params-schema";
import { HttpResourceNotFoundError } from "../../../errors/errors-type/http-resource-not-found-error";
import { DeleteObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { documentFilePath, venueFileKey } from "../../../services/venue-private-file";
import { s3Client } from "../../../services/upload-config-sw";
import { randomUUID } from "crypto";
import { DocumentRepositoryInterface } from "../../../repositories/interface/document-repository-interface";
import { HttpBadRequestError } from "../../../errors/errors-type/htttp-bad-request-error";

class UpdateDocumentController {
    constructor(private updateDocumentUseCase: UpdateDocumentUseCase, private documentRepository: DocumentRepositoryInterface) { }
    async handle(req: Request, resp: Response) {
        try {
            const param = updateDocumentSchema.parse(req.body);
            const document = await this.documentRepository.getById(param.documentId);
            
            if (!document || (param.proposalId !== undefined && param.proposalId !== document.proposalId)) {
                throw new HttpResourceNotFoundError("Documento não encontrado");
            }
            if (param.isSignedContract && document.paymentId) {
                throw new HttpBadRequestError("Comprovantes de pagamento não podem ser marcados como contrato assinado.");
            }

            let fileUrl: string | undefined;

            if (req.file) {
                const fileKeyUpload = `${Date.now()}-${randomUUID()}-${req.file.originalname}`;
                const params = {
                    Bucket: process.env.AWS_BUCKET_NAME!,
                    Key: fileKeyUpload,
                    Body: req.file.buffer,
                    ContentType: req.file.mimetype,
                };
                await s3Client.send(new PutObjectCommand(params));

                // Atualiza a URL pública do arquivo
                fileUrl = `https://${process.env.AWS_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com/${fileKeyUpload}`;
            }

            const {title, documentId} = param
            const documentById = await this.updateDocumentUseCase.execute({
                documentId,
                data:{
                    imageUrl: fileUrl,
                    title,
                    fileType: req.file ? (req.file.mimetype === "application/pdf" ? "PDF" : "IMAGE") : undefined,
                    isSignedContract: param.isSignedContract ?? (req.file ? false : undefined),
                }
            });
            const oldKey = req.file && !document.paymentId ? venueFileKey(document.imageUrl) : null;
            if (oldKey) {
                await s3Client.send(new DeleteObjectCommand({ Bucket: process.env.AWS_BUCKET_NAME, Key: oldKey }))
                    .catch(() => console.error("Documento substituído com limpeza anterior pendente."));
            }

            return resp.json({ ...documentById, data: documentFilePath(documentById.data) });
        } catch (error) {
            // Chamar o handleErrors para formatar o erro
            const errorResponse = handleErrors(error);

            // Retornar a resposta formatada
            return resp.status(errorResponse.statusCode).json(errorResponse.body);
        }
    }
}

export { UpdateDocumentController }
