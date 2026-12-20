import { $fetch } from "ofetch";
import { useRuntimeConfig } from "nuxt/server";

export function getMailConfig(event) {
  // Worker bindings can arrive after Nuxt initializes its shared configuration.
  const config = useRuntimeConfig();
  const env = event.context.cloudflare?.env;
  const inbox = (env?.NUXT_DEV_MAIL_TO ?? config.devMailTo)?.trim();
  if (inbox && !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(inbox)) {
    throw new Error("Set NUXT_DEV_MAIL_TO to a single email address");
  }
  const apiKey = env?.NUXT_MAILGUN_API_KEY ?? config.mailgunApiKey;
  const domain = env?.NUXT_MAILGUN_DOMAIN ?? config.mailgunDomain;
  if (!domain) throw new Error("Set NUXT_MAILGUN_DOMAIN for password emails");
  const baseUrl = (
    (env?.NUXT_MAILGUN_BASE_URL ?? config.mailgunBaseUrl) ||
    "https://api.eu.mailgun.net"
  ).replace(/\/+$/, "");
  const url = `${baseUrl}/v3/${encodeURIComponent(domain)}/messages`;
  return { apiKey, inbox, url };
}

export async function sendEmail(
  from,
  to,
  subject,
  message,
  { apiKey, inbox, url },
) {
  try {
    return await $fetch(url, {
      method: "POST",
      body: new URLSearchParams({
        from: from,
        to: inbox || to,
        ...(inbox ? { "h:Reply-To": inbox } : {}),
        subject: subject,
        text: message,
      }),
      headers: {
        Accept: "*/*",
        Authorization: "Basic " + btoa("api" + ":" + apiKey),
      },

      retry: 3,
      retryDelay: 1000,
      retryStatusCodes: [408, 429, 500, 502, 503, 504],
    });
  } catch (error) {
    throw new Error(`Network error: ${error.message}`);
  }
}
