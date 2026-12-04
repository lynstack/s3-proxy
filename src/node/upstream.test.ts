import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { nodeUpstream } from "./upstream.ts";

interface Seen {
  method?: string;
  url?: string;
  headers: IncomingMessage["headers"];
  body: string;
}

let server: Server;
let base: string;
let seen: Seen;
let answer: (res: import("node:http").ServerResponse) => void;

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      seen = {
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString(),
      };
      answer(res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(() => {
  answer = (res) => res.end("ok");
});

function streamOf(text: string): ReadableStream<Uint8Array> {
  return new Response(text).body as ReadableStream<Uint8Array>;
}

describe("nodeUpstream", () => {
  it("sends a streamed upload with its Content-Length, not chunked", async () => {
    const res = await nodeUpstream({
      url: `${base}/bucket/key?X-Amz-Signature=abc`,
      method: "PUT",
      headers: new Headers({ "content-type": "text/plain", "x-amz-meta-a": "b" }),
      body: streamOf("hello"),
      contentLength: 5,
    });

    expect(res.status).toBe(200);
    expect(seen.method).toBe("PUT");
    expect(seen.url).toBe("/bucket/key?X-Amz-Signature=abc");
    expect(seen.headers["content-length"]).toBe("5");
    expect(seen.headers["transfer-encoding"]).toBeUndefined();
    expect(seen.headers["content-type"]).toBe("text/plain");
    expect(seen.headers["x-amz-meta-a"]).toBe("b");
    expect(seen.body).toBe("hello");
  });

  it("sends an empty upload with Content-Length 0", async () => {
    await nodeUpstream({
      url: `${base}/bucket/key`,
      method: "PUT",
      headers: new Headers(),
      body: null,
      contentLength: 0,
    });

    expect(seen.headers["content-length"]).toBe("0");
  });

  it("sets Host from the URL, as the signature expects", async () => {
    await nodeUpstream({
      url: `${base}/k`,
      method: "GET",
      headers: new Headers(),
      body: null,
      contentLength: null,
    });

    expect(seen.headers.host).toBe(new URL(base).host);
  });

  it("returns a compressed body as is", async () => {
    const gzipped = gzipSync("hello");
    answer = (res) => {
      res.writeHead(200, { "Content-Encoding": "gzip", "Content-Length": gzipped.length });
      res.end(gzipped);
    };
    const res = await nodeUpstream({
      url: `${base}/k`,
      method: "GET",
      headers: new Headers(),
      body: null,
      contentLength: null,
    });

    expect(res.headers.get("content-encoding")).toBe("gzip");
    expect(Buffer.from(await res.arrayBuffer())).toEqual(gzipped);
  });

  it("never follows a redirect", async () => {
    answer = (res) => {
      res.writeHead(307, { Location: "https://elsewhere.test/" });
      res.end();
    };
    const res = await nodeUpstream({
      url: `${base}/k`,
      method: "GET",
      headers: new Headers(),
      body: null,
      contentLength: null,
    });

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("https://elsewhere.test/");
  });

  it("drops headers about the connection", async () => {
    answer = (res) => {
      res.setHeader("Connection", "close");
      res.setHeader("ETag", '"e"');
      res.end("chunked body");
    };
    const res = await nodeUpstream({
      url: `${base}/k`,
      method: "GET",
      headers: new Headers(),
      body: null,
      contentLength: null,
    });

    expect(res.headers.has("connection")).toBe(false);
    expect(res.headers.has("transfer-encoding")).toBe(false);
    expect(res.headers.get("etag")).toBe('"e"');
    expect(await res.text()).toBe("chunked body");
  });

  it.each([
    ["HEAD", 200],
    ["GET", 304],
  ])("returns no body for %s with %i", async (method, status) => {
    answer = (res) => {
      res.writeHead(status, { "Content-Length": "5" });
      res.end();
    };
    const res = await nodeUpstream({
      url: `${base}/k`,
      method,
      headers: new Headers(),
      body: null,
      contentLength: null,
    });

    expect(res.status).toBe(status);
    expect(res.body).toBeNull();
    expect(res.headers.get("content-length")).toBe("5");
  });

  it("rejects when the endpoint can't be reached", async () => {
    await expect(
      nodeUpstream({
        url: "http://127.0.0.1:1/k",
        method: "GET",
        headers: new Headers(),
        body: null,
        contentLength: null,
      }),
    ).rejects.toThrow();
  });
});
