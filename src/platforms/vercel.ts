import { parseConfig } from "../core/config.ts";
import { createProxy } from "../core/proxy.ts";
import { nodeUpstream } from "../node/upstream.ts";

/** The query parameter `vercel.json` puts the original path in when it rewrites to the function. */
export const PATH_PARAM = "s3proxyPath";

const handler = createProxy(parseConfig(process.env), nodeUpstream);

/** The request as the browser sent it, before the rewrite moved its path into the query. */
export function originalRequest(request: Request): Request | null {
  const url = new URL(request.url);
  const params = url.search.slice(1).split("&");
  const path = params.find((param) => param.startsWith(`${PATH_PARAM}=`));
  if (path === undefined) return null;
  // The rest of the query is kept byte for byte: re-encoding it could break the signature.
  const rest = params.filter((param) => param !== path && param !== "");
  url.search = rest.length > 0 ? `?${rest.join("&")}` : "";
  try {
    url.pathname = `/${decodeURIComponent(path.slice(PATH_PARAM.length + 1))}`;
  } catch {
    return null;
  }
  return new Request(url, {
    method: request.method,
    headers: request.headers,
    body: request.body,
    duplex: "half",
  });
}

export default {
  fetch(request: Request): Promise<Response> {
    const original = originalRequest(request);
    return original ? handler(original) : Promise.resolve(new Response(null, { status: 404 }));
  },
};
