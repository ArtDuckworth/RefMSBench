export class ApiError extends Error {
  constructor(message, kind, status = null) {
    super(message);
    this.name = "ApiError";
    this.kind = kind;
    this.status = status;
  }
}
export const isRequestCancelled = (error) => error?.kind === "cancelled";

export async function requestJson(url, { timeoutMs, ...options } = {}) {
  const timeout = AbortSignal.timeout(
    timeoutMs ?? (options.method === "POST" ? 60000 : 12000),
  );
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeout])
    : timeout;
  try {
    const response = await fetch(url, { ...options, signal });
    const data = await response.json().catch(() => null);
    if (!response.ok)
      throw new ApiError(
        data?.error || `Request failed (HTTP ${response.status}).`,
        "http",
        response.status,
      );
    if (data === null)
      throw new ApiError(
        "The command centre returned an invalid response.",
        "protocol",
      );
    return data;
  } catch (error) {
    if (options.signal?.aborted)
      throw new ApiError("Request cancelled.", "cancelled");
    if (timeout.aborted)
      throw new ApiError(
        "The command centre took too long to respond. Check job status before retrying.",
        "timeout",
      );
    if (error instanceof ApiError) throw error;
    throw new ApiError(
      "Cannot reach the command centre. Check the connection and job status before retrying.",
      "network",
    );
  }
}

export function createApi() {
  const controller = new AbortController();
  return {
    getJson: (url) => requestJson(url, { signal: controller.signal }),
    post: (url, body = {}) =>
      requestJson(url, {
        signal: controller.signal,
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    dispose: () => controller.abort(),
  };
}

// Completion-based scheduling never overlaps reads or retries mutation requests.
export function startPolling(work, delay, onError = console.error) {
  let stopped = false,
    timer;
  async function tick() {
    try {
      await work();
    } catch (error) {
      onError(error);
    } finally {
      if (!stopped) timer = setTimeout(tick, delay);
    }
  }
  timer = setTimeout(tick, delay);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

export function singleFlight(work) {
  let pending;
  return (...args) => {
    if (!pending)
      pending = Promise.resolve()
        .then(() => work(...args))
        .finally(() => {
          pending = null;
        });
    return pending;
  };
}
