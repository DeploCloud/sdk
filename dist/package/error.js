export class PackageError extends Error {
    step;
    constructor(step, message) {
        super(`${step}: ${message}`);
        this.name = "PackageError";
        this.step = step;
    }
}
