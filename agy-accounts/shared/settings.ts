import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const accountsSettings = defineSettings({
  id: "display",
  scope: "host",
  version: 1,
  schema: z.object({
    displayMode: z.enum(["used", "remaining"]).default("used"),
  }),
});
