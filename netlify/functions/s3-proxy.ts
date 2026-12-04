// Netlify reads `config` from this file itself, so it can't be re-exported.
export { default } from "../../src/platforms/netlify.ts";
export const config = { path: "/*" };
