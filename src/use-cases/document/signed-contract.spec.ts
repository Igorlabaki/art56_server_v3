import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DocumentRepositoryInterface } from "../../repositories/interface/document-repository-interface";
import { CreateDocumentController } from "./create-document/controller-create-document";
import { CreateDocumentUseCase } from "./create-document/use-case-create-document";
import { UpdateDocumentController } from "./update-document/controller-update-document";
import { UpdateDocumentUseCase } from "./update-document/use-case-update-document";

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("../../services/upload-config-sw", () => ({ s3Client: { send } }));

const document = { id: "document", proposalId: "proposal", imageUrl: "old.pdf", paymentId: null };
const repository = { create: vi.fn(), getById: vi.fn(), update: vi.fn() };
const documents = repository as unknown as DocumentRepositoryInterface;
const upload = { buffer: Buffer.from("pdf"), mimetype: "application/pdf", originalname: "contract.pdf" };

function request(body: object, file?: typeof upload) {
    return { body, file } as Request;
}

function reply() {
    const result = { status: vi.fn(), json: vi.fn() };
    result.status.mockReturnValue(result);
    return { result, response: result as unknown as Response };
}

beforeEach(() => {
    vi.resetAllMocks();
    send.mockResolvedValue({});
    repository.getById.mockResolvedValue(document);
    repository.create.mockResolvedValue(document);
    repository.update.mockResolvedValue(document);
});

describe("registro de contrato assinado em Documentos", () => {
    it("salva o booleano enviado pelo formulário multipart", async () => {
        const controller = new CreateDocumentController(new CreateDocumentUseCase(documents), documents);
        const { response, result } = reply();
        await controller.handle(request({ title: "Contrato", proposalId: "proposal", isSignedContract: "true" }, upload), response);
        expect(repository.create).toHaveBeenCalledWith(expect.objectContaining({ proposalId: "proposal", isSignedContract: true }));
        expect(result.status).toHaveBeenCalledWith(201);
    });

    it("permite desmarcar e exige a indicação explícita ao substituir o arquivo", async () => {
        const controller = new UpdateDocumentController(new UpdateDocumentUseCase(documents), documents);
        const { response } = reply();
        const body = { documentId: "document", proposalId: "proposal", title: "Contrato" };
        await controller.handle(request({ ...body, isSignedContract: "false" }), response);
        expect(repository.update).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ isSignedContract: false }) }));
        await controller.handle(request(body, upload), response);
        expect(repository.update).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ isSignedContract: false }) }));
        await controller.handle(request({ ...body, isSignedContract: "true" }, upload), response);
        expect(repository.update).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ isSignedContract: true }) }));
    });

    it("rejeita a marcação de comprovante e de documento de outra proposta antes do upload", async () => {
        const controller = new UpdateDocumentController(new UpdateDocumentUseCase(documents), documents);
        const { response, result } = reply();
        const body = { documentId: "document", proposalId: "proposal", title: "Contrato", isSignedContract: "true" };
        repository.getById.mockResolvedValueOnce({ ...document, paymentId: "payment" });
        await controller.handle(request(body, upload), response);
        expect(result.status).toHaveBeenLastCalledWith(400);
        await controller.handle(request({ ...body, proposalId: "other" }, upload), response);
        expect(result.status).toHaveBeenLastCalledWith(404);
        expect(repository.update).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();
    });
});
