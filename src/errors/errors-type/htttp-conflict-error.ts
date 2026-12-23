export class HttpConflictError extends Error {
    statusCode: number;
    name: string;
    message: string;
    
    constructor(message: string, exact = false) {
        super(message);
        this.statusCode = 409;
        this.name = "Conflito";
        this.message = exact ? message : `${message} ja registrado.`;
    }
}
