// Preserve native ESM import when the TypeScript entrypoint compiles to CommonJS.
module.exports = () => import("jose");
