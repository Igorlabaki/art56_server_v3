import { Request, Response } from "express";
import { handleErrors } from "../../../errors/error-handler";
import { RegisterGoogleUserUseCase } from "./use-case-register-google-user";
import { registerGoogleUserSchema } from "../../../zod/auth/register-google-user-params-schema";

class RegisterGoogleUserController {
    constructor(private registerGoogleUserUseCase: RegisterGoogleUserUseCase) { }

    async handle(req: Request, resp: Response) {
        try {
            const body = registerGoogleUserSchema.parse(req.body);

            // Esperar a execução do caso de uso
            const response = await this.registerGoogleUserUseCase.execute(body);
            // Retornar o token
            return resp.json(response);

        } catch (error) {
            const errorResponse = handleErrors(error);

            // Retornar a resposta formatada
            return resp.status(errorResponse.statusCode).json(errorResponse.body);
        }
    }
}

export { RegisterGoogleUserController };
