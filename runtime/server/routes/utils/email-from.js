import { schema } from "#framecore-cms/config";
import { eq } from "drizzle-orm";

export async function getEmailFrom(db) {
  const { settings } = schema;
  const [row] = await db
    .select({ emailFrom: settings.emailFrom })
    .from(settings)
    .where(eq(settings.id, 1));

  const sender = row?.emailFrom?.trim();
  if (!sender || /[\r\n]/.test(sender)) {
    throw new Error("Missing or invalid settings.emailFrom for id 1");
  }
  return sender;
}
