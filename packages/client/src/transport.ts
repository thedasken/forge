import {
  type HttpErrorResponse,
  httpErrorMessages,
  httpErrorResponse,
} from "@forge/contracts";

type Failure =
  | {
      kind: "http";
      status: number;
      code: HttpErrorResponse["code"] | undefined;
    }
  | { kind: "network" }
  | { kind: "invalid-response"; status: number };

export class ForgeRequestError extends Error {
  constructor(public readonly failure: Failure) {
    super(
      failure.kind === "network"
        ? "Network request failed"
        : failure.kind === "invalid-response"
          ? "Invalid server response"
          : failure.code === undefined
            ? "HTTP request failed"
            : httpErrorMessages[failure.code],
    );
    this.name = "ForgeRequestError";
  }
}

// Orval uses this export as the default TanStack Query error type.
export type ErrorType<_GeneratedError> = ForgeRequestError;

async function readErrorCode(response: Response, signal?: AbortSignal | null) {
  try {
    const body: unknown = await response.json();
    signal?.throwIfAborted();
    const result = httpErrorResponse.safeParse(body);
    return result.success ? result.data.code : undefined;
  } catch {
    signal?.throwIfAborted();
    return undefined;
  }
}

export async function request<T>(
  url: string,
  options?: RequestInit,
): Promise<T> {
  const signal = options?.signal;
  signal?.throwIfAborted();
  let response: Response;
  try {
    response = await fetch(url, { ...options, redirect: "manual" });
  } catch {
    signal?.throwIfAborted();
    throw new ForgeRequestError({ kind: "network" });
  }

  signal?.throwIfAborted();

  if (!response.ok) {
    throw new ForgeRequestError({
      kind: "http",
      status: response.status,
      code: await readErrorCode(response, signal),
    });
  }

  if (
    response.status === 204 ||
    response.status === 205 ||
    options?.method?.toUpperCase() === "HEAD"
  ) {
    return undefined as T;
  }

  try {
    // Successful JSON shapes come from the server's route contracts.
    const body: unknown = await response.json();
    signal?.throwIfAborted();
    return body as T;
  } catch {
    signal?.throwIfAborted();
    throw new ForgeRequestError({
      kind: "invalid-response",
      status: response.status,
    });
  }
}
