# Framecore CMS

A Nuxt 4 module for Cloudflare D1 + R2. It includes `/admin`, the `/cms/*` API,
login/password reset, configurable fields, file uploads, charts and CSV export.
The CMS owns its Tailwind configuration and styles. The module connects Tailwind
to the site's Vite build automatically, reusing an existing Tailwind plugin when
present. The host needs no copied CMS styles, icon plugin or image provider.
To match the site's heading and body fonts, see [Site fonts](#site-fonts-optional).

## Use in a site

Requires Nuxt 4.6.4 or newer in the 4.x series and Node.js 22.22.3+, 24.15.0+
or 26+. The CMS uses `nuxt/server` so server utilities come from the site's
configured server builder rather than a separate CMS copy of H3 or Nitro.

Choose a versioned Git installation or a local checkout. Run the installation
command in the consuming site's directory.

**From GitHub**, use a pinned tag for deployment and CI, once the tag has been
created and pushed:

```sh
npm install "github:ArtMooney/framecore-cms#0.6.0"
```

The site can then be built without a local CMS checkout. To update later, run
the same command with the new release tag.

**From a local checkout**, keep the CMS repository next to the site. Run
`npm install` in the CMS repository first, then run this in the site:

```sh
npm install ../framecore-cms
```

This saves `file:../framecore-cms` as the dependency. CMS source and style changes
are processed by the site's dev server. See [Develop the CMS in a site](#develop-the-cms-in-a-site)
for the full development workflow.

**To switch between local and Git installations**, run the other installation
command in the site and restart its dev server. The command updates
`package.json` and `package-lock.json`; commit both when selecting a released
version for the site.

Enable the module in either case:

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  modules: ["framecore-cms"],
});
```

## Database schema and CMS configuration

Keep all table definitions in the consuming site's database schema, including
`users` and `static_content`. Use `server/cms.config.ts` to configure the editor:
which tables can be edited, field settings, graphs and content templates.
It imports the schema; it does not define tables.

A typical site keeps these files together:

```text
server/
  db/
    schema.ts       # All of the site's Drizzle table definitions
  cms.config.ts     # Imports the schema and configures the CMS
drizzle.config.ts   # Migration configuration for server/db/schema.ts
migrations/         # Database migrations owned by the site
```

The site's database client and migration tool use the same schema entry point.
For example, the site's `drizzle.config.ts` points to
`schema: "./server/db/schema.ts"`. This keeps database code independent of CMS
editor settings. If table definitions are later split into several files,
re-export them from `server/db/schema.ts` to keep one schema entry point.

Create the server-only CMS configuration file:

```ts
// server/cms.config.ts
import * as schema from "./db/schema";
export { schema };

export const cmsTables = [
  { id: "articles", name: "Articles", viewMode: "list" },
];
export const fieldsConfig = {
  articles: {
    id: { type: "integer", hidden: true },
    title: { type: "text", label: "Title", required: true },
    sortOrder: { type: "integer", hidden: true },
  },
};
export const graphConfig = {};
export const staticContentTypes = {};
```

The CMS uses the `schema` export and the site's Cloudflare bindings `DB` (D1)
and `FILES` (R2). `cmsTables[].id` and `fieldsConfig` use the schema's JavaScript
keys. Exporting the full schema does not make every table editable: `cmsTables`
controls which tables the editor exposes.

The built-in login expects a `schema.users` table with `id`, `email`, `password`
and `resetId` fields. The `/cms/static` content endpoint expects
`schema.static_content`; JSON editing uses `title` and `content`. These are
JavaScript export/field names; each site chooses the SQL table and column names,
constraints and extra fields. For example, `users` may map to an
`admin_accounts` SQL table. The CMS never creates or migrates these tables.

### Authentication limits and upgrade to 0.5.0

**Before deploying 0.5.0**, export `cmsAuthAttempts` from the site's schema,
generate a migration and apply it once to each D1 database. Keep this table
out of `cmsTables`. Login and password reset requests require this table.
No additional secrets, bindings or scheduled tasks are needed.

```ts
// server/db/schema.ts — include index in the existing sqlite-core imports
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const cmsAuthAttempts = sqliteTable(
  "cms_auth_attempts",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    bucket: text("bucket").notNull(),
    expiresAt: integer("expires_at").notNull(),
  },
  (t) => [
    index("cms_auth_bucket_expiry").on(t.bucket, t.expiresAt),
    index("cms_auth_expiry").on(t.expiresAt),
  ],
);
```

The equivalent SQL for sites using hand-written migrations is:

```sql
CREATE TABLE cms_auth_attempts (id INTEGER PRIMARY KEY AUTOINCREMENT, bucket TEXT NOT NULL, expires_at INTEGER NOT NULL);
CREATE INDEX cms_auth_bucket_expiry ON cms_auth_attempts (bucket, expires_at);
CREATE INDEX cms_auth_expiry ON cms_auth_attempts (expires_at);
```

| Request           | Rolling limit                                                                                                                                   |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /cms/login` | 10 requests per IP per minute                                                                                                                   |
| Wrong passwords   | After 5 failures for the same trimmed, lowercased email in 15 minutes, wait 30 seconds. Each further failure doubles the delay up to 5 minutes. |
| `POST /cms/reset` | 5 requests per IP per minute                                                                                                                    |
| Reset emails      | One per account every 2 minutes and at most 3 per rolling hour, across IPs                                                                      |

Requests over the IP limit or during a login delay return HTTP 429 with
`Retry-After` in seconds. Blocked requests do not extend the delay. A successful
login or password change clears the account's login failures. Recovery remains
available during a login delay.

The reset endpoint returns the same `ok` for unknown accounts and suppressed
emails. Suppression leaves the latest link intact. A reservation counts even if
the mail provider fails. The site should show a generic confirmation.

The CMS reads `CF-Connecting-IP` from the original Cloudflare request. Without
that header, clients share one fallback counter per endpoint. Sites and previews
using the same D1 database share counters. Rows contain a sequence number, a
hashed identifier and a millisecond expiry. Expired rows stop counting immediately
and are cleaned up on subsequent login or reset requests.

### Password email sender

Before upgrading a site that sends password emails, add `schema.settings` in
the site and apply its migration in each environment. The CMS reads
`settings.emailFrom` from the row with `id = 1` for both reset links and
password change notifications. Populate this row before deploying the new CMS.
For example, with SQL column names `id` and `email_from`:

```sql
INSERT INTO settings (id, email_from) VALUES (1, 'CMS <cms@example.com>');
```

Use the site's existing sender address. Keep settings out of `static_content`.
Omit `settings` from `cmsTables` to keep it server-only, or enable editing
as a [single-row table](#single-row-tables). Password emails always go to
the account's stored address. Site-specific forms may still need their own
environment variables.

### Editable tables

Each editable table needs an `id` primary key and a numeric `sortOrder` column.
Provide field settings for every column; use `hidden: true` for system columns.
Supported fields: text, textarea, integer, checkbox, date, dateRange, select,
file, fileImg and json.
Graph options must be JSON-compatible because they are sent to the admin through
the metadata API; JavaScript callbacks are not supported there.
For `json` content, `staticContentTypes` maps each row's title to its editable
nested fields.

To keep an existing config path, set
`cms: { config: "./server/db/cmsConfig.ts" }`. That file must also export `schema`.
The module reserves `/admin` and `/cms/*`; remove local copies of those routes.
The admin uses its own layout and sends `noindex, nofollow`.

### Single-row tables

Set `singleRow: true` on a list in the site's `server/cms.config.ts` when
editors should maintain a single record, for example:

```ts
export const cmsTables = [
  { id: "settings", name: "Settings", viewMode: "list", singleRow: true },
];
```

Configure `fieldsConfig` as for any editable list. Editors can add the first
row when the table is empty. Once a row exists, the admin hides Add, Delete,
sorting and drag handles. Save and Cancel still work. This option only affects
the editor. Enforce row limits and deletion rules in the site's database.

## Statistics (optional)

Statistics is enabled per site and per table. Add a table to `cmsTables` with
`viewMode: "graph"` and define its views under the same key in `graphConfig`:

```ts
// In the site's server/cms.config.ts, for an existing schema.sales table:
export const cmsTables = [{ id: "sales", name: "Sales", viewMode: "graph" }];

export const graphConfig = {
  sales: [
    { type: "selectors", dateField: "soldAt" },
    {
      type: "bar",
      labelField: "product",
      dateField: "soldAt",
      datasets: [{ label: "Records per product" }],
    },
  ],
};
```

Define the table's fields in `fieldsConfig` as usual. The statistics list and
CSV export use those same visible fields, labels and order as the editing form.
Fields with `hidden: true` are excluded. Dates and date ranges are formatted
consistently in both views; CSV filenames use the selected table's ID.
No booking-specific field names or table named `statistics` are required.

For a site without statistics, keep its content tables in `viewMode: "list"`
and export `graphConfig = {}`. A graph table is hidden from the table selector
when its matching `graphConfig` entry is missing or empty. No statistics table
or view is added automatically by the module.

## Site fonts (optional)

The CMS does not bundle fonts or choose font families. It reads the site's
`--font-body` and `--font-heading` CSS variables. Font files and font names
stay in the consuming site.

**If the variables already exist globally**, no CSS changes are needed.
This also applies to CSS-first Tailwind themes that already expose both values.

**For a JavaScript Tailwind config**, add the following block to the site's
existing main CSS file, after its `@config` directive, to use the same heading
and body fonts in the CMS:

```css
/* After the site's existing @config directive. */
:root {
  --font-body: theme(--font-body);
  --font-heading: theme(--font-heading);
}
```

This is a site-side integration step when matching both fonts. `theme(...)`
resolves `theme.fontFamily.body` and `theme.fontFamily.heading` from that site's
Tailwind config at build time. Keep the existing font imports and `@font-face`
rules. Do not repeat the font names in the CMS config.

For example, Boråssajten adds this block in `app/assets/css/main.css`, while its
font names remain in `tailwind.config.js`.

**Without this setup**, the CMS still works and inherits the surrounding body
font. If only `--font-body` exists, headings fall back to that font. Plain CSS
inheritance does not read Tailwind's separate `heading` and `body` config keys.

## Environment

Configure all values in the **consuming site**: use that site's `.env` locally
and its hosting environment variables in production. The CMS repository does
not need its own `.env` file when used as a module. The module declares the
runtime config keys, so new sites can use the variable names below without
adding them to `nuxt.config.ts`.

Nuxt reads `.env` during development and builds; a built production server uses
its hosting environment instead. See [Nuxt runtime config](https://nuxt.com/docs/4.x/guide/going-further/runtime-config#environment-variables).

### Environment variables

**Server-side variables**

| Variable                    | When needed                      | Purpose / default                                                                         |
| --------------------------- | -------------------------------- | ----------------------------------------------------------------------------------------- |
| `NUXT_MAILGUN_API_KEY`      | Password emails                  | Mailgun API key, available only on the server.                                            |
| `NUXT_DEV_MAIL_TO`          | Isolated testing                 | Redirect all password emails and replies to one private inbox. Leave unset in production. |
| `NUXT_MAILGUN_DOMAIN`       | Password emails                  | Sending domain configured in Mailgun.                                                     |
| `NUXT_MAILGUN_BASE_URL`     | A different Mailgun API endpoint | Optional; defaults to `https://api.eu.mailgun.net`.                                       |
| `NUXT_CMS_SESSION_PASSWORD` | Admin login                      | Random server-only secret of at least 32 characters used to encrypt CMS session cookies.  |

**Public variables**

| Variable                     | When needed                       | Purpose / default                                                    |
| ---------------------------- | --------------------------------- | -------------------------------------------------------------------- |
| `NUXT_PUBLIC_IMAGE_BASE_URL` | Images served from another origin | Base URL used for CMS image previews. Defaults to the site's origin. |

A nonempty `NUXT_DEV_MAIL_TO` receives password reset links and password change
notifications for every account. Use it only in an isolated test environment
with a private inbox. An empty value keeps normal delivery.

Admin login checks the email address and password against the site's `users` table.
The administrator password is sent only when logging in. The CMS then uses an
encrypted HttpOnly cookie, scoped to `/cms`, with a server-enforced 30-day
lifetime. JavaScript cannot read this cookie. Password changes invalidate the
account's existing sessions. Logout removes the browser's session cookie.
Production uses HTTPS; local HTTP is supported on localhost and loopback IPs.

Generate `NUXT_CMS_SESSION_PASSWORD` once with a cryptographically random source,
for example `openssl rand -hex 32`. Keep it stable across deployments and all
instances of the same site. Use a separate secret for each site/environment;
rotating it signs everyone out. It must never be a public variable.
On Cloudflare, the CMS reads this secret from the request's environment binding,
so it can be configured at runtime without including it in the build.

Password emails require the Mailgun key and domain along with the
[sender stored in D1](#password-email-sender).
Regular login and content editing do not need Mailgun configuration.

**Upgrading to 0.6.0** requires renaming `NUXT_CMS_MAILGUN_DOMAIN` to
`NUXT_MAILGUN_DOMAIN` and any custom `NUXT_CMS_MAILGUN_BASE_URL` to
`NUXT_MAILGUN_BASE_URL` in each environment that sends password emails.
Rename any corresponding Nuxt runtime config entries to `mailgunDomain` and
`mailgunBaseUrl`. The CMS no longer reads the old names.

Image preview URLs use `<NUXT_PUBLIC_IMAGE_BASE_URL>/cms-files/<filename>`.
If the base URL is omitted, the site must serve those files at
`/cms-files/<filename>` on its own origin.

When the site enables `@nuxt/image`, stored-image previews reuse its configured
provider to request 80px WebP renditions. Without Nuxt Image, previews use the
original file URL. Both paths load images lazily. Uploads and stored original
files are unchanged; the CMS adds no required image dependency or provider.

Example for the **site's** `.env`, using placeholder values:

```dotenv
# Required for admin login; replace with a generated secret, never commit it:
NUXT_CMS_SESSION_PASSWORD=replace-with-a-random-secret-of-at-least-32-characters
# Required when using password emails:
NUXT_MAILGUN_API_KEY=your-mailgun-api-key
NUXT_MAILGUN_DOMAIN=mg.example.com
# Optional override; this is already the default:
NUXT_MAILGUN_BASE_URL=https://api.eu.mailgun.net

# Optional: image preview origin.
NUXT_PUBLIC_IMAGE_BASE_URL=https://files.example.com
```

### Upgrading to 0.4.0

CMS requests no longer need an HTTP Basic header. Older clients may still send
one. The CMS ignores it. The module no longer registers `userName`, `userPass`
or their `public` equivalents in Nuxt runtime config. If the site's own APIs
still use these settings, declare them in the site's `nuxt.config.ts` and keep
their environment variables until those APIs have been migrated.

`GET /cms/static` is public and returns every row of `static_content`. Keep
private data in separate tables. Admin operations still require the session
cookie and `NUXT_CMS_SESSION_PASSWORD`. Password reset, validation and password
change requests must use POST from the site's own origin.

### Upgrading from password persistence

Set `NUXT_CMS_SESSION_PASSWORD` in the site's local environment and its production
and preview runtime secrets, update the pinned CMS dependency, then rebuild and
deploy the site. For 0.5.0, apply the authentication migration above first.
Existing administrators must log in again. The old persisted login cookie
is removed automatically. The CMS no longer installs `pinia-plugin-persistedstate`.

The CMS UI handles the new protocol itself. Custom clients of protected `/cms/*`
endpoints must log in through `POST /cms/login` and keep the returned session
cookie instead of sending administrator credentials with each request. `GET /cms/session` checks the session and
`POST /cms/logout` clears its cookie. These requests must use the site's own
origin.

Password reset links now expire after 30 minutes and work once. Outstanding
links issued by older CMS versions must be requested again. The CMS generates
reset links using the request's site origin and `/admin`; configure a reverse
proxy to preserve the site's request URL if one is used. On Cloudflare, the CMS
uses the original Worker request URL for origin checks, secure cookies and reset
links, even when the server adapter reconstructs an internal HTTP URL. It does
not trust client-supplied forwarded host or protocol headers.

Tables with `backupRef` are archived automatically when selected, as before.
The CMS now moves expired date-range rows through `POST /cms/archive-items`
in a single D1 transaction, so a failed copy cannot delete the source records.

### Cloudflare bindings

Configure these in the consuming site's Cloudflare project for each environment:

| Binding | Resource    | Used for                                             |
| ------- | ----------- | ---------------------------------------------------- |
| `DB`    | D1 database | All CMS queries, including admin login.              |
| `FILES` | R2 bucket   | Content creation, saving, deletion and file uploads. |

These are resource bindings, not `.env` API keys. The current single-item
create, save and delete handlers require `FILES`, even for items without files.
The CMS accesses D1 through `DB`; Cloudflare account IDs and API tokens used by
site-specific migration or deployment tools are not CMS runtime requirements.

## Develop the CMS in a site

Keep this repository next to the site that imports it. Install the CMS
repository's dependencies and run its checks:

```sh
npm install
npm test
```

In the consuming site, link the repository and start that site's dev server:

```sh
npm install ../framecore-cms
npm run dev
```

Edit the shared code in this repository and verify it in the consuming site's
`/admin`, using that site's schema, configuration and Cloudflare bindings.
Restart the site's dev server after changing the module registration in
`module.mjs`. Verify affected sites before releasing a shared update.

Edit `tailwind.config.js` for the CMS theme and base styles. `runtime/cms.css`
loads that config, registers the CMS component sources and imports Tailwind
and the datepicker stylesheet. The consuming site's normal Vite build compiles
them, including during development. There is no separate CSS build command or
generated CSS file to commit.

CMS components use normal Tailwind utility classes such as `h-auto` and `flex`.
The stylesheet generates those utilities under `.cms-admin`, alongside the
scoped base and form styles. Theme values are compiled inline so the CMS does
not replace the host's theme variables. Tailwind's global Preflight reset is
omitted. The datepicker uses its standard `dp-` classes and stylesheet.

## Versions

Record changes under `Unreleased` in [CHANGELOG.md](./CHANGELOG.md). When
preparing a release, move those entries to a section with the version number
and actual release date, then keep `Unreleased` for upcoming changes.

All shared code lives in this repository. Bump `package.json`, run the tests
and verify the consuming sites, then commit and tag the release. Consumers can install
`github:ArtMooney/framecore-cms#0.6.0` once that tag has been pushed. Pin a tag
or commit for deployed sites. Each site updates the dependency and redeploys
when it wants the new version. There is no npm publication requirement.

The local `file:../framecore-cms` dependency used by Boråssajten requires both
repositories side by side. Replace it with a pushed Git tag/commit before
building in CI where only the site repository is checked out.
