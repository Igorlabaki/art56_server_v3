import { UpdateContactRequestParams } from "../../../zod/contact/update-contact-params-schema"
import { HttpConflictError } from "../../../errors/errors-type/htttp-conflict-error"
import { PartnerLinkError } from "../../../functions/partner-link"
import { ContactRepositoryInterface } from "../../../repositories/interface/contact-repository-interface"
import { HttpResourceNotFoundError } from "../../../errors/errors-type/http-resource-not-found-error"

class UpdateContactUseCase {
    constructor(private contactRepository: ContactRepositoryInterface) { }

    async load(contactId: string) {
        const contact = await this.contactRepository.getById(contactId)
        if (!contact) {
            throw new HttpResourceNotFoundError("Contacto")
        }
        return contact
    }

    async execute(param: UpdateContactRequestParams) {
        const contact = await this.contactRepository.getById(param.contactId)

        if (!contact) {
            throw new HttpResourceNotFoundError("Contacto")
        }
        //

        const updatedContact = await this.contactRepository.update(param).catch((error: unknown) => {
            if (error instanceof PartnerLinkError && error.code === "HISTORY") {
                throw new HttpConflictError("Historico de parceria");
            }
            throw error;
        })

        if (!updatedContact) {
            throw new HttpConflictError("Locacao")
        }

        const formatedResponse = {
            success: true,
            message: `Contacto atualizado(a) com sucesso`,
            data: {
                ...updatedContact
            },
            count: 1,
            type: "Contact"
        }

        return formatedResponse
    }
}

export { UpdateContactUseCase }
