import { cmsTables } from "#framecore-cms/config";
import { defineEventHandler, createError } from "nuxt/server";
import { checkAuthentication } from "./utils/check-authentication.js";

export default defineEventHandler(async (event) => {
  if (!(await checkAuthentication(event))) {
    throw createError({
      statusCode: 401,
      statusMessage: "Failed to login",
    });
  }

  if (cmsTables.length === 0) {
    throw createError({
      statusCode: 500,
      statusMessage: "No tables found",
    });
  }

  return cmsTables;
});
