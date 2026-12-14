import { Request, Response } from "express"
import { UpdateUserPasswordCase } from "./use-case-update-user-password"
import { handleErrors } from "../../../errors/error-handler";
import { UpdatePasswordRequestParams, updatePasswordSchema } from "../../../zod/auth/update-password-params-schema";
import { AuthenticatedRequest } from "../../../types/authenticated-request";
import { HttpForbiddenError } from "../../../errors/errors-type/http-forbidden-error";


class UpdateUserPasswordController {
    constructor(private updatePasswordUseCase: UpdateUserPasswordCase) { }
    async handle(req: Request, resp: Response) {
        try {
            const body: UpdatePasswordRequestParams = req.body

            const validatedData = updatePasswordSchema.parse(body);
            if (validatedData.userId !== (req as AuthenticatedRequest).user?.id) {
                throw new HttpForbiddenError("Você só pode alterar a própria senha.");
            }


            const userByid = await this.updatePasswordUseCase.execute(validatedData)

            return resp.status(200).json(userByid);

        } catch (error) {
            // Chamar o handleErrors para formatar o erro
            const errorResponse = handleErrors(error);
            // Retornar a resposta formatada
            return resp.status(errorResponse.statusCode).json(errorResponse.body);
          }
    }
}

export { UpdateUserPasswordController }
