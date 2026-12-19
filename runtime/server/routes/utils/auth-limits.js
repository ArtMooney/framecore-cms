import { schema } from "#framecore-cms/config";
import { createError } from "nuxt/server";
import { and, eq, gt, inArray, lte, sql } from "drizzle-orm";
import { sha256 } from "./sha256.js";

const { cmsAuthAttempts: attempts } = schema;
const minute = 60_000;
const loginWindow = 15 * minute;
const mailWindow = 60 * minute;

function reject(event, retryAt) {
  const seconds = Math.max(1, Math.ceil((retryAt - Date.now()) / 1000));
  // Nitro 2 uses response headers while H3 2 reads them from the error.
  event.res.headers.set("Retry-After", String(seconds));
  throw createError({
    statusCode: 429,
    headers: { "Retry-After": String(seconds), "Cache-Control": "no-store" },
    statusMessage: `Too many attempts. Try again in ${seconds} seconds.`,
  });
}

// Reserve before password verification or mail delivery. A single conditional
// INSERT keeps concurrent Workers from spending the same remaining slot.
async function reserve(db, bucket, windowMs, nextAllowed, event) {
  const now = Date.now();
  const active = and(eq(attempts.bucket, bucket), gt(attempts.expiresAt, now));
  const result = await db.get(sql`
    INSERT INTO ${attempts} (${sql.identifier(attempts.bucket.name)}, ${sql.identifier(attempts.expiresAt.name)})
    SELECT ${bucket}, ${now + windowMs}
    WHERE (SELECT ${nextAllowed} FROM ${attempts} WHERE ${active}) <= ${now}
    RETURNING ${sql.identifier(attempts.id.name)} AS id
  `);
  if (result || !event) return result;
  // Only blocked requests need the retry time. This read never grants access.
  const { retryAt } = await db
    .select({ retryAt: nextAllowed })
    .from(attempts)
    .where(active)
    .get();
  reject(event, retryAt);
}

export async function limitAuthIp(event, db, action) {
  event.res.headers.set("Cache-Control", "no-store");
  if (!attempts) {
    throw createError({
      statusCode: 503,
      statusMessage:
        "Configure schema.cmsAuthAttempts before enabling CMS authentication",
    });
  }
  // Use only the platform request. With no client IP, share one fallback
  // bucket rather than trusting forwarding headers or disabling the limit.
  const ip =
    event.context.cloudflare?.request?.headers?.get("cf-connecting-ip") ||
    "unknown";
  const bucket = await sha256(`ip:${action}:${ip}`);
  const limit = action === "login" ? 10 : 5;
  // Bound cleanup work after an idle period. Expired rows never count.
  const expired = db
    .select({ id: attempts.id })
    .from(attempts)
    .where(lte(attempts.expiresAt, Date.now()))
    .limit(100);
  await db.delete(attempts).where(inArray(attempts.id, expired));
  await reserve(
    db,
    bucket,
    minute,
    sql`
    CASE WHEN count(*) >= ${limit} THEN min(${attempts.expiresAt}) ELSE 0 END
  `,
    event,
  );
}

function loginBucket(email) {
  return sha256("login:" + email.trim().toLowerCase());
}

export async function reserveLogin(event, db, email) {
  const bucket = await loginBucket(email);
  // Start at 30 seconds after five failures, then double up to five minutes.
  // Expiring attempts can shorten the wait. Blocked requests never extend it.
  return reserve(
    db,
    bucket,
    loginWindow,
    sql`
    CASE WHEN count(*) < 5 THEN 0
      ELSE min(max(${attempts.expiresAt}) - ${loginWindow}
        + min(300000, 30000 << (count(*) - 5)), min(${attempts.expiresAt}))
    END
  `,
    event,
  );
}

export async function clearLoginAttempts(db, email, throughId) {
  const bucket = await loginBucket(email);
  await db
    .delete(attempts)
    .where(
      and(
        eq(attempts.bucket, bucket),
        throughId === undefined ? undefined : lte(attempts.id, throughId),
      ),
    );
}

export async function reserveResetMail(db, userId) {
  const bucket = await sha256("reset-mail:" + userId);
  // No Retry-After for this limit: the caller returns the same generic response.
  const slot = await reserve(
    db,
    bucket,
    mailWindow,
    sql`
    CASE WHEN count(*) = 0 THEN 0
      WHEN count(*) >= 3 THEN min(${attempts.expiresAt})
      ELSE max(${attempts.expiresAt}) - ${mailWindow - 2 * minute}
    END
  `,
  );
  return !!slot;
}
