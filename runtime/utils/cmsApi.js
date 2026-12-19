import { $fetch } from "ofetch";

export function cmsRequest(url, options = {}) {
  return $fetch(url, {
    ...options,
    credentials: "same-origin",
  });
}

export function apiErrorMessage(
  error,
  fallback = "Something went wrong. Please try again.",
) {
  if ((error.statusCode ?? error.status) >= 500) return fallback;
  return (
    error.data?.statusMessage ||
    error.data?.message ||
    error.statusMessage ||
    fallback
  );
}
