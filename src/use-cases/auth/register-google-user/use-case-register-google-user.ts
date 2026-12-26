import { randomBytes } from "node:crypto"
import { google } from "googleapis"
import { z } from "zod"
import dayjs from "dayjs"
import { hash } from "bcryptjs"
import { AccessTokenProvider } from "../../../provider/access-token-provider"
import { HttpTokenError } from "../../../errors/errors-type/http-token-error"
import { GenerateRefreshToken } from "../../../provider/generate-refresh-token"
import { UserRepositoryInterface } from "../../../repositories/interface/user-repository-interface"
import { RegisterGoogleUserRequestParams } from "../../../zod/auth/register-google-user-params-schema"
import { SessionRepositoryInterface } from "../../../repositories/interface/session-repository-interface"

class RegisterGoogleUserUseCase {
    constructor(
        private userRepository: UserRepositoryInterface,
        private sessionRepository: SessionRepositoryInterface
    ) { }

    async execute({ googleToken }: RegisterGoogleUserRequestParams) {
        const audience = process.env.GOOGLE_CLIENT_ID?.trim()
        if (!audience) throw new HttpTokenError()
        const claims = await this.verify(googleToken, audience)
        const linked = await this.userRepository.getByGoogleId(claims.sub)
        if (linked && linked.email.toLowerCase() !== claims.email.toLowerCase()) throw new HttpTokenError()
        if (!linked && (process.env.EVENTHUB_QA_EXISTING_ONLY === "1" ||
            await this.userRepository.getByEmail(claims.email))) throw new HttpTokenError()

        const user = linked ?? await this.userRepository.register({
            email: claims.email,
            username: claims.name || claims.email.split("@")[0],
            googleId: claims.sub,
            avatarUrl: claims.picture,
            password: await hash(randomBytes(32).toString("hex"), 12)
        })
        if (!user) throw new HttpTokenError()
        const accessToken = await new AccessTokenProvider().execute(user)

        const generateRefreshToken = new GenerateRefreshToken()
        const refreshToken = await generateRefreshToken.execute(user.id)

        if (!refreshToken) {
            throw new HttpTokenError()
        }

        // Create session
        const expiresAt = dayjs.unix(refreshToken.expireIn).toDate();

        const session = await this.sessionRepository.create({
            expiresAt: expiresAt,
            userId: refreshToken.userId,
            refreshTokenId: refreshToken.id,
        })

        if (!session) {
            throw new Error("Erro ao criar sessão")
        }

        return { accessToken, session }
    }
    private async verify(idToken: string, audience: string) {
        try {
            const ticket = await new google.auth.OAuth2().verifyIdToken({ idToken, audience })
            return z.object({
                sub: z.string().min(1),
                email: z.string().email(),
                email_verified: z.literal(true),
                aud: z.literal(audience),
                iss: z.enum(["accounts.google.com", "https://accounts.google.com"]),
                exp: z.number().gt(Date.now() / 1000),
                name: z.string().optional(),
                picture: z.string().optional()
            }).parse(ticket.getPayload())
        } catch {
            throw new HttpTokenError()
        }
    }
}

export { RegisterGoogleUserUseCase }
