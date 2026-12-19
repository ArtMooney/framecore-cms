import { schema, cmsTables, fieldsConfig } from "#framecore-cms/config";
import { defineEventHandler, createError, readBody } from "nuxt/server";
import { checkAuthentication } from "./utils/check-authentication.js";
import { getTableColumns } from "drizzle-orm";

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

  const table = schema[tableName];
  const columns = getTableColumns(table);
  const fields = fieldsConfig[tableName];

  return Object.keys(columns).map((key) => ({
    name: key,
    type: fields[key].type,
    select_options: fields[key].select_options,
    label: fields[key].label,
    required: fields[key].required,
    hidden: fields[key].hidden,
  }));
});
