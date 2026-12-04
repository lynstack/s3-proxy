/** Runs the proxy as an HTTP server: `node src/platforms/node.ts` (also the Docker image). */
import { createServer } from "node:http";
import { parseConfig } from "../core/config.ts";
import { createProxy } from "../core/proxy.ts";
import { toNodeListener } from "../node/listener.ts";
import { nodeUpstream } from "../node/upstream.ts";

const handler = createProxy(parseConfig(process.env), nodeUpstream);
// Large uploads on slow links outlast Node's 5-minute default; put limits in front of the proxy.
const server = createServer({ requestTimeout: 0 }, toNodeListener(handler));
const port = Number(process.env.PORT ?? 8080);
server.listen(port, process.env.HOST ?? "0.0.0.0", () => {
  console.log(`s3-proxy listening on port ${port}`);
});
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
