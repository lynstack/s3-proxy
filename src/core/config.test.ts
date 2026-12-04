import { describe, expect, it } from "vitest";
import { unstable_readConfig } from "wrangler";
import { parseConfig } from "./config.ts";

const bucket = { endpoint: "https://s3.test", origins: ["https://x.test"] };

describe("parseConfig", () => {
  it("reads each bucket's endpoint, style and origins", () => {
    const config = parseConfig({
      BUCKETS: { abc: bucket, def: { ...bucket, style: "virtual" } },
    });

    expect(config.get("abc")).toEqual({
      endpoint: new URL("https://s3.test"),
      style: "path",
      origins: ["https://x.test"],
    });
    expect(config.get("def")?.style).toBe("virtual");
  });

  it("reads BUCKETS from a JSON string, as environment variables carry it", () => {
    const config = parseConfig({ BUCKETS: JSON.stringify({ abc: bucket }) });

    expect([...config.keys()]).toEqual(["abc"]);
  });

  it("accepts bucket names with dots in path style", () => {
    expect(parseConfig({ BUCKETS: { "files.example.com": bucket } }).size).toBe(1);
  });

  it("accepts the config in wrangler.jsonc", () => {
    const { vars } = unstable_readConfig({ config: "wrangler.jsonc" });

    expect(parseConfig(vars).size).toBeGreaterThan(0);
  });

  it.each([
    ["missing", undefined],
    ["not JSON", "{abc"],
    ["null", null],
    ["an array", []],
    ["empty", {}],
  ])("rejects BUCKETS that is %s", (_, buckets) => {
    expect(() => parseConfig({ BUCKETS: buckets })).toThrow(/BUCKETS/);
  });

  it.each([
    ["too short", "ab"],
    ["upper case", "Abc-files"],
    ["ending in a hyphen", "abc-"],
    ["with two dots in a row", "a..b"],
    ["an IP address", "192.168.1.1"],
  ])("rejects a bucket name that is %s", (_, name) => {
    expect(() => parseConfig({ BUCKETS: { [name]: bucket } })).toThrow(/not a valid bucket name/);
  });

  it.each([
    ["a list of origins alone", ["https://x.test"]],
    ["without an endpoint", { origins: [] }],
    ["with an endpoint that is a bare host", { ...bucket, endpoint: "s3.test" }],
    ["with an endpoint that has a path", { ...bucket, endpoint: "https://s3.test/abc" }],
    ["with an endpoint that isn't http(s)", { ...bucket, endpoint: "ftp://s3.test" }],
    ["with an unknown style", { ...bucket, style: "subdomain" }],
    ["with an unknown field", { ...bucket, origin: "https://x.test" }],
    ["with origins that aren't an array", { ...bucket, origins: "https://x.test" }],
    ["with an origin that isn't a string", { ...bucket, origins: [1] }],
    ["with an origin with a trailing slash", { ...bucket, origins: ["https://x.test/"] }],
    ["with an origin in upper case", { ...bucket, origins: ["https://X.test"] }],
    ["with an origin with a default port", { ...bucket, origins: ["https://x.test:443"] }],
    ["with an origin without a scheme", { ...bucket, origins: ["x.test"] }],
    ["with a wildcard origin", { ...bucket, origins: ["*"] }],
  ])("rejects a bucket %s", (_, settings) => {
    expect(() => parseConfig({ BUCKETS: { abc: settings } })).toThrow(/BUCKETS\["abc"\]/);
  });

  it("rejects virtual-hosted style for a bucket name with dots", () => {
    expect(() => parseConfig({ BUCKETS: { "a.b.c": { ...bucket, style: "virtual" } } })).toThrow(
      /dots/,
    );
  });
});
