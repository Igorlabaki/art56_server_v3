import { HttpResourceNotFoundError } from "../../../errors/errors-type/http-resource-not-found-error";
import { DateEventRepositoryInterface } from "../../../repositories/interface/data-event-repository-interface";

class DeleteDateEventUseCase {
    constructor(
        private dateeventRepository: DateEventRepositoryInterface,
    ) { }

    async execute(param: string) {

        // Validate if dateevent exists
        const dateEvent = await this.dateeventRepository.getById(param)

        if (!dateEvent) {
            throw new HttpResourceNotFoundError("Data")
        }
        //

        const deletedDateEvent = await this.dateeventRepository.delete(param)

        const formatedResponse = {
            success: true,
            message: `Data deletada com sucesso`,
            data: {
                ...deletedDateEvent
            },
            count: 1,
            type: "DateEvent"
        }

        return formatedResponse
    }
}

export { DeleteDateEventUseCase }
