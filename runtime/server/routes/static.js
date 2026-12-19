import { schema } from "#framecore-cms/config";
import { defineEventHandler } from "nuxt/server";
import { useDrizzle } from "../db.js";

const { static_content } = schema;

export default defineEventHandler(async (event) => {
  const db = useDrizzle(event.context.cloudflare.env.DB);
  return db.select().from(static_content).all();
});
