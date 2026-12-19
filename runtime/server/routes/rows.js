import { schema, cmsTables } from "#framecore-cms/config";
import { defineEventHandler, createError, readBody } from "nuxt/server";
import { checkAuthentication } from "./utils/check-authentication.js";
import { asc, desc } from "drizzle-orm";
import { useDrizzle } from "../db.js";

export default defineEventHandler(async (event) => {
  if (!(await checkAuthentication(event))) {
    throw createError({
      statusCode: 401,
      statusMessage: "Failed to login",
    });
  }

  const body = await readBody(event);

  const tableName = body?.table_id;

  if (!cmsTables.some((t) => t.id === tableName)) {
    throw createError({
      statusCode: 400,
      statusMessage: "Invalid table",
    });
  }

  const db = useDrizzle(event.context.cloudflare.env.DB);
  const sortField = body?.field_name ?? "sortOrder";
  const sortOrder = body?.sort_order ?? "asc";
  const column = schema[tableName][sortField];
  const order = sortOrder === "asc" ? asc(column) : desc(column);

  return db.select().from(schema[tableName]).orderBy(order).all();
});
