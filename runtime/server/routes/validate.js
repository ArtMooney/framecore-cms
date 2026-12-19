import { schema } from "#framecore-cms/config";
import { defineEventHandler, createError, readBody } from "nuxt/server";
import { isValidResetToken } from "./utils/reset-token.js";
import { requirePost } from "./utils/request.js";
import { useDrizzle } from "../db.js";
import { eq } from "drizzle-orm";

const { users } = schema;

export default defineEventHandler(async (event) => {
  requirePost(event);
  const body = await readBody(event);

  if (typeof body?.validation !== "string" || !body.validation) {
    throw createError({
      statusCode: 400,
      statusMessage: "Missing a validation code",
    });
  }

  if (!isValidResetToken(body.validation)) {
    throw createError({
      statusCode: 404,
      statusMessage: "Invalid or expired validation code",
    });
  }

  const db = useDrizzle(event.context.cloudflare.env.DB);
  const user = await db
    .select()
    .from(users)
    .where(eq(users.resetId, body.validation));

  if (!user || user.length === 0) {
    throw createError({
      statusCode: 404,
      statusMessage: "Invalid validation code",
    });
  }

  return "ok";
});
