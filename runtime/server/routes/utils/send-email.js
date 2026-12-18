import { $fetch } from "ofetch";
import { useRuntimeConfig } from "nuxt/server";

export function getDevMailTo(config) {
  const inbox = config.devMailTo?.trim();
  if (inbox && !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(inbox)) {
    throw new Error("Set NUXT_DEV_MAIL_TO to a single email address");
  }
  return inbox;
}

export async function sendEmail(from, to, subject, message, apiKey) {
  const config = useRuntimeConfig();
  const inbox = getDevMailTo(config);
  const baseUrl = config.cmsMailgunBaseUrl.replace(/\/$/, "");
  const url = `${baseUrl}/v3/${encodeURIComponent(config.cmsMailgunDomain)}/messages`;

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
