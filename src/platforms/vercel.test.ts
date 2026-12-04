import { beforeAll, describe, expect, it, vi } from "vitest";

let originalRequest: typeof import("./vercel.ts").originalRequest;

beforeAll(async () => {
  vi.stubEnv("BUCKETS", JSON.stringify({ bkt: { endpoint: "https://s3.test", origins: [] } }));
  ({ originalRequest } = await import("./vercel.ts"));
  vi.unstubAllEnvs();
});

describe("originalRequest", () => {
  it("restores the path and keeps the rest of the query byte for byte", () => {
    const query = "X-Amz-Signature=abc&response-content-disposition=a%20b%2Bc";
    const req = originalRequest(
      new Request(`https://p.test/api/proxy?s3proxyPath=bkt%2Fk%20ey&${query}`),
    );

    expect(req?.url).toBe(`https://p.test/bkt/k%20ey?${query}`);
  });

  it("keeps the method, headers and body", async () => {
    const req = originalRequest(
      new Request("https://p.test/api/proxy?s3proxyPath=bkt/k", {
        method: "PUT",
        headers: { "Content-Length": "5" },
        body: "hello",
      }),
    );

    expect(req?.method).toBe("PUT");
    expect(req?.headers.get("content-length")).toBe("5");
    expect(await req?.text()).toBe("hello");
  });

  it.each([
    ["without the rewrite's parameter", "https://p.test/api/proxy?X-Amz-Signature=abc"],
    ["with a path that doesn't decode", "https://p.test/api/proxy?s3proxyPath=%E0%A4%A"],
  ])("returns null for a request %s", (_, url) => {
    expect(originalRequest(new Request(url))).toBeNull();
  });
});
