export class ResendDeliveryError extends Error {
  constructor(category, retryable, retryAfterMs = 0) {
    super(category);
    this.category = category;
    this.retryable = retryable;
    this.retryAfterMs = retryAfterMs;
  }
}

const retryAfter = (response) => {
  const value = response.headers.get("retry-after");
  if (!value) return 0;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const timestamp = Date.parse(value);
  return Number.isNaN(timestamp) ? 0 : Math.max(0, timestamp - Date.now());
};

const responseCategory = async (response) => {
  try {
    const body = await response.json();
    return typeof body.name === "string" ? body.name : typeof body.type === "string" ? body.type : `http_${response.status}`;
  } catch {
    return `http_${response.status}`;
  }
};

export const sendWithResend = async ({ apiKey, fetchImpl = fetch, id, payloadJson }) => {
  let response;
  try {
    response = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `twenty-system/${id}`,
      },
      body: payloadJson,
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ResendDeliveryError("network_error", true);
  }
  if (response.ok) return;

  const category = await responseCategory(response);
  const retryable =
    response.status === 408 ||
    response.status === 429 ||
    response.status >= 500 ||
    (response.status === 409 && category === "concurrent_idempotent_requests");
  throw new ResendDeliveryError(category, retryable, retryAfter(response));
};
