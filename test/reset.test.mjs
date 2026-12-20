import { cmsAuthAttempts, installAttempts, clock } from "./auth-fixture.mjs";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { after, before, beforeEach, test } from "node:test";
import { H3 } from "h3";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import {
  createResetToken,
  isValidResetToken,
  RESET_TOKEN_TTL,
} from "../runtime/server/routes/utils/reset-token.js";
import {
  hashPassword,
  verifyPassword,
} from "../runtime/server/routes/utils/password.js";

const fixtureKey = Symbol.for("framecore-cms.reset-test");
const fixture = {
  schema: {
    cmsAuthAttempts,
    settings: sqliteTable("site_settings", {
      id: integer("id").primaryKey(),
      emailFrom: text("email_from"),
    }),
    users: sqliteTable("admin_accounts", {
      id: integer("id").primaryKey(),
      email: text("email"),
      password: text("password"),
      resetId: text("reset_id"),
    }),
  },
  runtimeConfig: {
    mailgunDomain: "mg.example.test",
    mailgunBaseUrl: "https://api.mailgun.test/",
    mailgunApiKey: "test-key",
  },
  sentEmails: [],
  failEmail: false,
};
globalThis[fixtureKey] = fixture;

const fixtureSource = `const fixture = globalThis[Symbol.for("framecore-cms.reset-test")];`;
const sources = {
  "#framecore-cms/config": `${fixtureSource} export const { schema } = fixture;`,
  "nuxt/internal/server-runtime-config": `${fixtureSource}
    export const useRuntimeConfig = () => fixture.runtimeConfig;`,
  ofetch: `${fixtureSource}
    export const $fetch = async (url, options) => {
      if (fixture.failEmail) throw new Error("Email service unavailable");
      fixture.sentEmails.push({url, options});
      return {id: "message-id"};
    };`,
};
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (Object.hasOwn(sources, specifier)) {
      return {
        url: `data:text/javascript,${encodeURIComponent(sources[specifier])}`,
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});

const sqlite = new DatabaseSync(":memory:");
const d1 = {
  prepare(sql) {
    const statement = sqlite.prepare(sql);
    let values = [];
    return {
      bind(...parameters) {
        values = parameters;
        return this;
      },
      async raw() {
        return statement.all(...values).map((row) => Object.values(row));
      },
      async all() {
        return { results: statement.all(...values) };
      },
      async run() {
        statement.run(...values);
        return { success: true };
      },
    };
  },
};
const routes = {};
let originalPassword;

before(async () => {
  installAttempts(sqlite);
  sqlite.exec(
    "CREATE TABLE site_settings (id INTEGER PRIMARY KEY, email_from TEXT)",
  );
  sqlite.exec(
    "CREATE TABLE admin_accounts (id INTEGER PRIMARY KEY, email TEXT, password TEXT, reset_id TEXT)",
  );
  originalPassword = await hashPassword("original-password");
  for (const name of ["reset", "validate", "new-password"]) {
    routes[name] = (
      await import(`../runtime/server/routes/${name}.js`)
    ).default;
  }
});

beforeEach(() => {
  sqlite.exec("DELETE FROM auth_log");
  sqlite.exec("DELETE FROM site_settings");
  sqlite
    .prepare("INSERT INTO site_settings VALUES (1, ?)")
    .run(" CMS <cms@example.test> ");
  sqlite.exec("DELETE FROM admin_accounts");
  sqlite
    .prepare("INSERT INTO admin_accounts VALUES (1, ?, ?, NULL)")
    .run("Admin@example.test", originalPassword);
  delete fixture.runtimeConfig.devMailTo;
  fixture.sentEmails = [];
  fixture.failEmail = false;
});

after(() => {
  hooks.deregister();
  sqlite.close();
  delete globalThis[fixtureKey];
});

async function request(
  name,
  body,
  {
    method = "POST",
    origin = "https://site.example.test",
    cloudflareUrl,
    env,
    ip,
    headers = {},
  } = {},
) {
  const app = new H3({ silent: true });
  app.all("/**", async (event) => {
    event.context.cloudflare = {
      env: { DB: d1, ...env },
      ...(cloudflareUrl || ip
        ? {
            request: new Request(cloudflareUrl || origin, {
              headers: ip ? { "cf-connecting-ip": ip } : {},
            }),
          }
        : {}),
    };
    return routes[name](event);
  });
  const response = await app.fetch(
    new Request(`${origin}/cms/${name}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );
  return { status: response.status, body: await response.text() };
}

function storeToken(token) {
  sqlite.prepare("UPDATE admin_accounts SET reset_id = ?").run(token);
}

test("reset endpoints require same-origin POST and string input", async () => {
  for (const name of Object.keys(routes)) {
    assert.equal(
      (await request(name, undefined, { method: "GET" })).status,
      405,
    );
    for (const headers of [
      { Origin: "https://other.example.test" },
      { "Sec-Fetch-Site": "cross-site" },
    ]) {
      assert.equal((await request(name, {}, { headers })).status, 403, name);
    }
    assert.equal((await request(name, {})).status, 400);
  }
  assert.equal((await request("reset", { email: [] })).status, 400);
  assert.equal((await request("validate", { validation: {} })).status, 400);
  assert.equal(
    (await request("new-password", { password: {}, validation: "token" }))
      .status,
    400,
  );
});

test("unknown email addresses and SQL patterns return the same generic response", async () => {
  for (const email of ["missing@example.test", "%", "_dmin@example.test"]) {
    const response = await request("reset", { email });
    assert.deepEqual(response, { status: 200, body: "ok" });
  }
  assert.equal(fixture.sentEmails.length, 0);
  assert.equal(
    sqlite.prepare("SELECT reset_id FROM admin_accounts").get().reset_id,
    null,
  );
});

test("reset links use the site's origin and the stored email address", async () => {
  const response = await request("reset", {
    email: " admin@EXAMPLE.test ",
    pageuri: "https://another.example.test/steal-token?existing=query",
  });
  assert.equal(response.status, 200);
  const token = sqlite
    .prepare("SELECT reset_id FROM admin_accounts")
    .get().reset_id;
  assert.equal(isValidResetToken(token), true);
  assert.equal(fixture.sentEmails.length, 1);
  const message = fixture.sentEmails[0].options.body;
  assert.equal(message.get("from"), "CMS <cms@example.test>");
  assert.equal(message.get("to"), "Admin@example.test");
  assert.ok(
    message
      .get("text")
      .includes(`https://site.example.test/admin?validation=${token}`),
  );
  assert.ok(!message.get("text").includes("another.example.test"));
});

test("password reset uses the current Worker's mail bindings", async () => {
  const env = {
    NUXT_MAILGUN_API_KEY: "worker-key",
    NUXT_MAILGUN_DOMAIN: "mail.worker.test",
    NUXT_MAILGUN_BASE_URL: "https://api.worker.test/",
    NUXT_DEV_MAIL_TO: "preview@worker.test",
  };
  const result = await request(
    "reset",
    { email: "admin@example.test" },
    { env },
  );
  assert.equal(result.status, 200);
  const [{ url, options }] = fixture.sentEmails;
  assert.equal(url, "https://api.worker.test/v3/mail.worker.test/messages");
  assert.equal(
    options.headers.Authorization,
    `Basic ${btoa("api:worker-key")}`,
  );
  assert.equal(options.body.get("to"), env.NUXT_DEV_MAIL_TO);
});

test("a private inbox receives all password emails and replies", async () => {
  fixture.runtimeConfig.devMailTo = " dev@example.test ";
  assert.equal(
    (await request("reset", { email: "admin@example.test" })).status,
    200,
  );
  const { reset_id } = sqlite
    .prepare("SELECT reset_id FROM admin_accounts")
    .get();
  const change = await request("new-password", {
    validation: reset_id,
    password: "replacement",
  });
  assert.equal(change.status, 200);
  assert.equal(fixture.sentEmails.length, 2);
  for (const {
    options: { body },
  } of fixture.sentEmails) {
    assert.deepEqual(body.getAll("to"), ["dev@example.test"]);
    assert.equal(body.get("from"), "CMS <cms@example.test>");
    assert.equal(body.get("h:Reply-To"), "dev@example.test");
  }
});

test("invalid overrides preserve reset tokens and blank overrides keep normal delivery", async () => {
  const validation = createResetToken();
  storeToken(validation);
  const account = { email: "admin@example.test" };
  fixture.runtimeConfig.devMailTo = "dev@example.test,extra@example.test";
  assert.equal((await request("reset", account)).status, 500);
  assert.equal(
    sqlite.prepare("SELECT reset_id FROM admin_accounts").get().reset_id,
    validation,
  );
  assert.equal(fixture.sentEmails.length, 0);
  fixture.runtimeConfig.devMailTo = "  ";
  await request("reset", account);
  const { body } = fixture.sentEmails[0].options;
  assert.equal(body.get("to"), "Admin@example.test");
  assert.equal(body.has("h:Reply-To"), false);
});

test("missing or invalid senders preserve existing reset links for all accounts", async () => {
  const token = createResetToken();
  storeToken(token);
  for (const sender of [
    null,
    "   ",
    "a@example.test\nBcc: other@example.test",
  ]) {
    sqlite.exec("DELETE FROM site_settings");
    if (sender !== null) {
      sqlite.prepare("INSERT INTO site_settings VALUES (1, ?)").run(sender);
    }
    for (const email of ["admin@example.test", "missing@example.test"]) {
      assert.equal(
        (
          await request(
            "reset",
            { email },
            { ip: email === "admin@example.test" ? "192.0.2.1" : "192.0.2.2" },
          )
        ).status,
        500,
      );
    }
    assert.equal(
      sqlite.prepare("SELECT reset_id FROM admin_accounts").get().reset_id,
      token,
    );
    assert.equal(fixture.sentEmails.length, 0);
  }
});

test("reset tokens expire after 30 minutes and reject future or old-style codes", async () => {
  const now = Date.now();
  const token = createResetToken(now);
  assert.equal(isValidResetToken(token, now), true);
  assert.equal(isValidResetToken(token, now + RESET_TOKEN_TTL - 1), true);
  assert.equal(isValidResetToken(token, now + RESET_TOKEN_TTL), false);
  for (const invalid of [
    "%",
    "_",
    crypto.randomUUID(),
    createResetToken(now - RESET_TOKEN_TTL - 1000),
    createResetToken(now + 60000),
  ]) {
    storeToken(invalid);
    assert.equal(
      (await request("validate", { validation: invalid })).status,
      404,
    );
    assert.equal(
      (
        await request("new-password", {
          validation: invalid,
          password: "replacement",
        })
      ).status,
      404,
    );
  }
  assert.equal(
    sqlite.prepare("SELECT password FROM admin_accounts").get().password,
    originalPassword,
  );
});

test("SQL wildcard codes cannot match a real stored reset token", async () => {
  storeToken(createResetToken());
  for (const validation of ["%", "_", `${Date.now()}.%`]) {
    assert.equal((await request("validate", { validation })).status, 404);
    assert.equal(
      (await request("new-password", { validation, password: "replacement" }))
        .status,
      404,
    );
  }
});

test("a reset code changes the password once and preserves the hash format", async () => {
  sqlite.exec("UPDATE site_settings SET email_from = 'changed@example.test'");
  const validation = createResetToken();
  storeToken(validation);
  assert.equal((await request("validate", { validation })).status, 200);
  assert.equal(
    (await request("new-password", { validation, password: "replacement" }))
      .status,
    200,
  );
  const user = sqlite
    .prepare("SELECT password, reset_id FROM admin_accounts")
    .get();
  assert.equal(await verifyPassword("replacement", user.password), true);
  assert.equal(user.reset_id, "");
  assert.equal(fixture.sentEmails.length, 1);
  assert.equal(
    fixture.sentEmails[0].options.body.get("from"),
    "changed@example.test",
  );
  assert.equal(
    fixture.sentEmails[0].options.body.get("to"),
    "Admin@example.test",
  );
  assert.equal((await request("validate", { validation })).status, 404);
  assert.equal(
    (
      await request("new-password", {
        validation,
        password: "another-password",
      })
    ).status,
    404,
  );
});

test("simultaneous requests can only consume a reset token once", async () => {
  const validation = createResetToken();
  storeToken(validation);
  const responses = await Promise.all([
    request("new-password", { validation, password: "first-password" }),
    request("new-password", { validation, password: "second-password" }),
  ]);
  assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 404]);
});

test("a failed notification does not report a saved password change as failed", async (context) => {
  const validation = createResetToken();
  storeToken(validation);
  fixture.failEmail = true;
  context.mock.method(console, "error", () => {});
  assert.equal(
    (await request("new-password", { validation, password: "replacement" }))
      .status,
    200,
  );
  assert.equal(
    await verifyPassword(
      "replacement",
      sqlite.prepare("SELECT password FROM admin_accounts").get().password,
    ),
    true,
  );
});

test("a missing sender does not undo a password change", async (context) => {
  sqlite.exec("DELETE FROM site_settings");
  const validation = createResetToken();
  storeToken(validation);
  context.mock.method(console, "error", () => {});
  const response = await request("new-password", {
    validation,
    password: "replacement",
  });
  assert.equal(response.status, 200);
  assert.equal(fixture.sentEmails.length, 0);
  assert.equal(
    sqlite.prepare("SELECT reset_id FROM admin_accounts").get().reset_id,
    "",
  );
});

test("reset links keep Cloudflare's external HTTPS origin despite internal HTTP and forged forwarding headers", async () => {
  const response = await request(
    "reset",
    {
      email: "admin@example.test",
      pageuri: "https://client.example/steal-token",
    },
    {
      origin: "http://localhost:3000",
      cloudflareUrl: "https://site.example.test/cms/reset",
      headers: {
        "X-Forwarded-Host": "attacker.example",
        "X-Forwarded-Proto": "http",
      },
    },
  );
  assert.equal(response.status, 200);
  assert.equal(fixture.sentEmails.length, 1);
  const token = sqlite
    .prepare("SELECT reset_id FROM admin_accounts")
    .get().reset_id;
  const message = fixture.sentEmails[0].options.body.get("text");
  assert.ok(
    message.includes(`https://site.example.test/admin?validation=${token}`),
  );
  assert.ok(!message.includes("localhost"));
  assert.ok(!message.includes("attacker.example"));
  assert.ok(!message.includes("client.example"));
});

test("reset limits even unknown addresses to five requests per IP per minute", async (t) => {
  const advance = clock(t);
  const reset = (ip) =>
    request("reset", { email: "missing@example.test" }, { ip });
  for (let i = 0; i < 5; i++)
    assert.equal((await reset("192.0.2.1")).status, 200);
  assert.equal((await reset("192.0.2.1")).status, 429);
  assert.equal((await reset("192.0.2.2")).status, 200);
  advance(60);
  assert.equal((await reset("192.0.2.1")).status, 200);
  assert.equal(fixture.sentEmails.length, 0);
});

test("reset silently preserves the active link and sends at most one mail per two minutes and three per rolling hour", async (t) => {
  const advance = clock(t);
  const reset = (i) =>
    request(
      "reset",
      { email: i % 2 ? " ADMIN@example.test " : "admin@example.test" },
      { ip: "192.0.2." + i },
    );
  const results = await Promise.all(
    Array.from({ length: 8 }, (_, i) => reset(i)),
  );
  for (const result of results)
    assert.deepEqual(result, { status: 200, body: "ok" });
  assert.equal(fixture.sentEmails.length, 1);
  const token = () =>
    sqlite.prepare("SELECT reset_id FROM admin_accounts").get().reset_id;
  const first = token();
  advance(119);
  assert.deepEqual(await reset(10), { status: 200, body: "ok" });
  assert.equal(token(), first);
  assert.equal(fixture.sentEmails.length, 1);
  advance(1);
  await reset(11);
  assert.equal(fixture.sentEmails.length, 2);
  advance(120);
  await reset(12);
  assert.equal(fixture.sentEmails.length, 3);
  const third = token();
  advance(3359);
  assert.deepEqual(await reset(13), { status: 200, body: "ok" });
  assert.equal(token(), third);
  assert.equal(fixture.sentEmails.length, 3);
  advance(1);
  await reset(14);
  assert.equal(fixture.sentEmails.length, 4);
  assert.notEqual(token(), third);
});

test("reset mail limits are independent per account and separate from the IP quota", async (t) => {
  const advance = clock(t);
  sqlite.exec(
    "INSERT INTO admin_accounts VALUES (2,'second@example.test','unused',NULL)",
  );
  const send = (email) => request("reset", { email });
  for (const email of ["admin@example.test", "second@example.test"]) {
    assert.equal((await send(email)).status, 200);
    assert.equal((await send(email)).status, 200);
  }
  assert.deepEqual(
    fixture.sentEmails.map((m) => m.options.body.get("to")),
    ["Admin@example.test", "second@example.test"],
  );
  advance(120);
  await send("second@example.test");
  assert.equal(fixture.sentEmails.length, 3);
});

test("missing client IP shares one limit and ignores client forwarding headers", async () => {
  for (let i = 0; i < 6; i++) {
    const response = await request(
      "reset",
      { email: "missing@example.test" },
      {
        headers: {
          "X-Forwarded-For": "192.0.2." + i,
          "CF-Connecting-IP": "192.0.2." + i,
        },
      },
    );
    assert.equal(response.status, i < 5 ? 200 : 429);
  }
});
