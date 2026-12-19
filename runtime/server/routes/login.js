import { schema } from "#framecore-cms/config";
import { defineEventHandler, createError, readBody } from "nuxt/server";
import { verifyPassword } from "./utils/password.js";
import { useDrizzle } from "../db.js";
import { sql } from "drizzle-orm";
import { startCmsSession } from "./utils/session.js";
import { requirePost } from "./utils/request.js";
import {
  limitAuthIp,
  reserveLogin,
  clearLoginAttempts,
} from "./utils/auth-limits.js";

const { users } = schema;

export default defineEventHandler(async (event) => {
  requirePost(event);
  const db = useDrizzle(event.context.cloudflare.env.DB);
  await limitAuthIp(event, db, "login");
  const body = await readBody(event);

  if (
    typeof body?.email !== "string" ||
    !body.email.trim() ||
    typeof body?.password !== "string" ||
    !body.password
  ) {
    throw createError({
      statusCode: 400,
      statusMessage: "Missing email or password",
    });
  }

  const slot = await reserveLogin(event, db, body.email);
  const user = await db
    .select()
    .from(users)
    .where(sql`lower(${users.email}) = lower(${body.email.trim()})`);

  const passwordValid =
    user.length > 0 && (await verifyPassword(body.password, user[0].password));

  if (!passwordValid) {
    throw createError({
      statusCode: 401,
      statusMessage: "Error logging in",
    });
  }

  await clearLoginAttempts(db, body.email, slot.id);
  await startCmsSession(event, user[0]);

  return {
    success: true,
    data: {
      message: "Logged in successfully",
    },
  };
});
