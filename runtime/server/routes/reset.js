import { schema } from "#framecore-cms/config";
import {
  defineEventHandler,
  createError,
  readBody,
  useRuntimeConfig,
} from "nuxt/server";
import { getEmailFrom } from "./utils/email-from.js";
import { getDevMailTo, sendEmail } from "./utils/send-email.js";
import { messageEmailReset } from "./content/message-email-reset.js";
import { createResetToken } from "./utils/reset-token.js";
import { getCmsRequestURL, requirePost } from "./utils/request.js";
import { useDrizzle } from "../db.js";
import { eq, sql } from "drizzle-orm";

const { users } = schema;

export default defineEventHandler(async (event) => {
  requirePost(event);
  const config = useRuntimeConfig();
  const body = await readBody(event);

  if (typeof body?.email !== "string" || !body.email.trim()) {
    throw createError({
      statusCode: 400,
      statusMessage: "Missing email",
    });
  }

  const db = useDrizzle(event.context.cloudflare.env.DB);
  // Check mail configuration before changing reset tokens for any account.
  getDevMailTo(config);
  const emailFrom = await getEmailFrom(db);
  const user = await db
    .select()
    .from(users)
    .where(eq(sql`lower(${users.email})`, body.email.trim().toLowerCase()));

  if (user.length === 0) {
    return "ok"; // User not found, return same as if ok is a security measure
  }

  const resetId = createResetToken();

  try {
    await db
      .update(users)
      .set({ resetId: resetId })
      .where(eq(users.id, user[0].id));
  } catch (error) {
    throw createError({
      statusCode: 500,
      statusMessage: "Error saving user",
    });
  }

  const pageUrl = new URL("/admin", getCmsRequestURL(event)).href;
  await sendEmail(
    emailFrom,
    user[0].email,
    "Change password for your account on Simple CMS",
    await messageEmailReset(pageUrl, resetId),
    config.mailgunApiKey,
  );

  return "ok";
});
