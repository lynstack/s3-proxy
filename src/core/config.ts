/** Where one bucket lives and which browser origins may call it. */
export interface Bucket {
  /** The S3 endpoint, e.g. `https://s3.eu-west-1.amazonaws.com`. */
  endpoint: URL;
  /** `path`: `<endpoint>/<bucket>/<key>`. `virtual`: `<bucket>.<endpoint host>/<key>`. */
  style: "path" | "virtual";
  origins: string[];
}

/** The buckets the proxy serves, by name. */
export type Config = Map<string, Bucket>;

/** S3's bucket naming rules, which also cover R2's, B2's and MinIO's. */
const BUCKET_NAME = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const IP_ADDRESS = /^\d+\.\d+\.\d+\.\d+$/;
const BUCKET_FIELDS = new Set(["endpoint", "style", "origins"]);

/** Exactly what a browser sends in `Origin`, so a near miss such as a trailing slash fails here. */
function isOrigin(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    return new URL(value).origin === value;
  } catch {
    return false;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseBucket(name: string, value: unknown): Bucket {
  const at = `BUCKETS["${name}"]`;
  if (!BUCKET_NAME.test(name) || name.includes("..") || IP_ADDRESS.test(name)) {
    throw new Error(`BUCKETS: "${name}" is not a valid bucket name`);
  }
  if (!isObject(value)) throw new Error(`${at} must be an object with endpoint and origins`);
  for (const field of Object.keys(value)) {
    if (!BUCKET_FIELDS.has(field)) throw new Error(`${at}: unknown field "${field}"`);
  }

  const { endpoint, style = "path", origins } = value;
  if (!isOrigin(endpoint) || !/^https?:$/.test(new URL(endpoint).protocol)) {
    throw new Error(`${at}.endpoint must be an http(s) origin, e.g. "https://s3.amazonaws.com"`);
  }
  if (style !== "path" && style !== "virtual") {
    throw new Error(`${at}.style must be "path" or "virtual"`);
  }
  // `<bucket>.<host>` with a dot in the bucket falls outside the endpoint's wildcard certificate.
  if (style === "virtual" && name.includes(".")) {
    throw new Error(`${at}: a bucket name with dots needs style "path"`);
  }
  if (!Array.isArray(origins)) throw new Error(`${at}.origins must be an array of origins`);
  for (const origin of origins) {
    if (!isOrigin(origin)) {
      throw new Error(
        `${at}.origins: ${JSON.stringify(origin)} is not an origin (scheme://host[:port])`,
      );
    }
  }
  return { endpoint: new URL(endpoint), style, origins };
}

/** Reads `BUCKETS`, given as an object (Wrangler vars) or as a JSON string (any environment). */
export function parseConfig(vars: { BUCKETS?: unknown }): Config {
  let value = vars.BUCKETS;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      throw new Error("BUCKETS is not valid JSON");
    }
  }
  if (!isObject(value)) throw new Error("BUCKETS must map bucket names to their settings");
  const config: Config = new Map();
  for (const [name, bucket] of Object.entries(value)) config.set(name, parseBucket(name, bucket));
  if (config.size === 0) throw new Error("BUCKETS must name at least one bucket");
  return config;
}
