/** Runs the proxy on Deno: `deno run --allow-net --allow-env src/platforms/deno.ts`. */
import process from "node:process";
import { parseConfig } from "../core/config.ts";
import { createProxy } from "../core/proxy.ts";
import { nodeUpstream } from "../node/upstream.ts";

declare const Deno: {
  serve(
    options: { port: number; hostname: string; onListen: (address: { port: number }) => void },
    handler: (request: Request) => Promise<Response>,
  ): unknown;
};

const handler = createProxy(parseConfig(process.env), nodeUpstream);
Deno.serve(
  {
    port: Number(process.env.PORT ?? 8080),
    hostname: process.env.HOST ?? "0.0.0.0",
    onListen: ({ port }) => console.log(`s3-proxy listening on port ${port}`),
  },
  handler,
);
