import { readFileSync } from "node:fs";

const gateway = process.env.NUXT_PUBLIC_GATEWAY_URL;
let source = "";
if (!/^\/(?!\/)/.test(gateway)) {
  const { protocol, hostname, origin } = new URL(gateway);
  const validHost = /^(?:[a-z0-9_.-]+|\[[a-f0-9:]+\])$/i.test(hostname);
  if (!["http:", "https:"].includes(protocol) || !validHost) {
    throw new Error("NUXT_PUBLIC_GATEWAY_URL requires an HTTP(S) host or a same-origin path.");
  }
  source = " " + origin;
}
const template = readFileSync(new URL("./nginx.conf", import.meta.url), "utf8");
process.stdout.write(template.replace("__GATEWAY_SOURCE__", source));
