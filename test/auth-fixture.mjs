import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

// Custom SQL names exercise the host-owned schema mapping.
export const cmsAuthAttempts = sqliteTable("auth_log", {
  id: integer("sequence").primaryKey({ autoIncrement: true }),
  bucket: text("subject_hash").notNull(),
  expiresAt: integer("expires").notNull(),
});

export function installAttempts(db) {
  db.exec(`
    CREATE TABLE auth_log (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      subject_hash TEXT NOT NULL,
      expires INTEGER NOT NULL
    );
  `);
}

export function clock(t) {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  return (seconds) => {
    now += seconds * 1000;
  };
}
