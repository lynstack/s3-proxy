import { parseConfig } from "../core/config.ts";
import { createProxy } from "../core/proxy.ts";
import { nodeUpstream } from "../node/upstream.ts";

const handler = createProxy(parseConfig(process.env), nodeUpstream);

export default (request: Request): Promise<Response> => handler(request);
