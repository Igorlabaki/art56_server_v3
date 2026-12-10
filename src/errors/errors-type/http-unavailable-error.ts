export class HttpUnavailableError extends Error {
    statusCode: number;
    name: string;
    message: string;

    constructor(message: string) {
        super(message);
        this.statusCode = 503;
        this.name = "Indisponivel";
        this.message = message;
    }
}
