import { defineApp } from "convex/server";
import { v } from "convex/values";
import cloudflare from "jive-connector-backend-host-cloudflare/convex.config.js";

const app = defineApp({ env: { CONNECTION_KEY: v.optional(v.string()) } });
app.use(cloudflare, { env: { CONNECTION_KEY: app.env.CONNECTION_KEY } });
export default app;
