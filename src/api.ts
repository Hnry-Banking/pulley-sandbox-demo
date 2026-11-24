import createClient, { type Middleware } from "openapi-fetch";
import type { components, paths } from "./pulley";

export type BankAccount = components["schemas"]["BankAccount"];
export type AccountTransaction = components["schemas"]["AccountTransaction"];
export type PaymentInstruction = components["schemas"]["PaymentInstruction"];
export type Ping = components["schemas"]["Ping"];

export type RequestLogEntry = {
  method: string;
  path: string;
  status: number;
  durationMs: number;
  body: string;
};

export class PulleyApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(`${status}: ${message}`);
  }
}

const requestStartTimes = new WeakMap<Request, number>();
const logListeners: Array<(entry: RequestLogEntry) => void> = [];

export function onRequestLogged(listener: (entry: RequestLogEntry) => void) {
  logListeners.push(listener);
}

const requestLogger: Middleware = {
  onRequest({ request }) {
    requestStartTimes.set(request, performance.now());
  },
  async onResponse({ request, response }) {
    const startedAt = requestStartTimes.get(request) ?? performance.now();
    const entry: RequestLogEntry = {
      method: request.method,
      path: new URL(request.url).pathname.replace(/^\/pulley/, "") + new URL(request.url).search,
      status: response.status,
      durationMs: Math.round(performance.now() - startedAt),
      body: await response.clone().text(),
    };
    logListeners.forEach((listener) => listener(entry));
  },
};

export const pulley = createClient<paths>({ baseUrl: `${location.origin}/pulley` });
pulley.use(requestLogger);

type FetchResult<T> = { data?: T; error?: unknown; response: Response };

export async function unwrap<T>(call: Promise<FetchResult<T>>): Promise<T> {
  const { data, error, response } = await call;
  if (error !== undefined || data === undefined) {
    throw new PulleyApiError(response.status, errorMessage(error) ?? response.statusText);
  }
  return data;
}

function errorMessage(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "error" in error) {
    return String(error.error);
  }
  if (typeof error === "object" && error !== null && "message" in error) {
    return String(error.message);
  }
  return undefined;
}
