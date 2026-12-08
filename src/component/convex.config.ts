import { defineComponent } from "convex/server";
import { v } from "convex/values";

export default defineComponent("backendHostCloudflare", {
  env: {
    // Seals each connection's credential. Unset, nothing connects and nothing is opened.
    CONNECTION_KEY: v.optional(v.string()),
  },
});
