import { randomUUID } from "crypto";
import { Request, Response } from "express";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { s3Client } from "../../../services/upload-config-sw";
import { handleErrors } from "../../../errors/error-handler";
import { CreatePaymentUseCase } from "./use-case-create-payment";
import { CreatePaymentRequestParams, createPaymentSchema } from "../../../zod/payment/create-payment-params-schema";
import { CreateDocumentUseCase } from "../../document/create-document/use-case-create-document";
import { formatWallClockDateBr, parseDateOnlyWallClock } from "../../../functions/wall-clock-datetime";
import { paymentFilePath } from "../../../services/venue-private-file";

class CreatePaymentController {
    constructor(private createPaymentUseCase: CreatePaymentUseCase, private createDocumentUseCase : CreateDocumentUseCase) { }

    async handle(req: Request, resp: Response) {
        try {
            const body: CreatePaymentRequestParams = req.body;
            if (req.file) {
                // Gerando um nome único para o arquivo
                const fileKey = `${body.paymentDate}-${randomUUID()}-${req.file.originalname}`;
                const params = {
                    Bucket: process.env.AWS_BUCKET_NAME!,
                    Key: fileKey,
                    Body: req.file.buffer,
                    ContentType: req.file.mimetype,
                };
                await s3Client.send(new PutObjectCommand(params));

                // URL pública do arquivo
                const fileUrl = `https://${process.env.AWS_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com/${fileKey}`;
                // Salva no banco com a URL da imagem
                const response = await this.createPaymentUseCase.execute({ ...req.body, imageUrl: fileUrl });
                let documentationMirrorPending = false;
                if(response.success){
                    await this.createDocumentUseCase.execute({
                        title: `Comprovante-${formatWallClockDateBr(parseDateOnlyWallClock(body.paymentDate))}`,
                        paymentId: response.data.id, imageUrl: fileUrl, fileType: "IMAGE", proposalId: body.proposalId,
                    }).catch(() => {
                        documentationMirrorPending = true;
                        console.error("Pagamento confirmado sem vínculo no espelho de documentos.");
                    });
                }
          
                return resp.status(201).json({ ...response, data: { ...paymentFilePath(response.data), documentationMirrorPending } });
            }

            // Esperar a execução do caso de uso
            const response = await this.createPaymentUseCase.execute({ ...body, imageUrl: undefined });
            return resp.status(201).json({ ...response, data: paymentFilePath(response.data) });

        } catch (error) {
            // Chamar o handleErrors para formatar o erro
            const errorResponse = handleErrors(error);

            // Retornar a resposta formatada
            return resp.status(errorResponse.statusCode).json(errorResponse.body);
        }
    }
}

export { CreatePaymentController };
