import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { connectionTables, deviceSignInTable } from "jive-abstract-connector";
import { boundDeployment, jobIdentity } from "./pilotShape";

export default defineSchema({
  ...connectionTables,
  deviceSignIns: deviceSignInTable,
  deploymentReceipts: defineTable({
    receiptHash: v.string(), connection: v.string(), job: jobIdentity, deployment: boundDeployment,
    tokenId: v.string(), issuedAt: v.number(), expiresAt: v.number(),
    revokedAt: v.optional(v.number()), audit: v.optional(v.string()), flags: v.optional(v.array(v.string())),
  }).index("by_receipt", ["receiptHash"]),
});
