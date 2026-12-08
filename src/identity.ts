import type { ConnectorIdentity } from "jive-abstract-connector";

export const cloudflareIdentity = {
  system: "cloudflare",
  name: "Cloudflare",
  connect: { inputs: [], steps: [{ kind: "device-code" }, { kind: "done" }] },
} as const satisfies ConnectorIdentity;
