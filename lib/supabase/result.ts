import "server-only";
import { log } from "@/lib/logger";

/** Safe to expose; never attach the provider's message, query, payload, or cause. */
export class DataUnavailable extends Error {
  constructor() {
    super("We couldn't verify your data. Please try again shortly.");
    this.name = "DataUnavailable";
  }
}

export function dataUnavailable(operation: string): never {
  log.error("data.unavailable", { operation });
  throw new DataUnavailable();
}

/** Read failures must not become empty results. Also handles rejected transport promises. */
export async function databaseResult<T extends { error?: unknown; data?: unknown; count?: number | null }>(request: PromiseLike<T>, operation: string): Promise<T> {
  let result: T;
  try {
    result = await request;
  } catch {
    return dataUnavailable(operation);
  }
  if (result.error) dataUnavailable(operation);
  // Opt-in exact counts detect API row caps without displaying a partial financial dataset.
  if (typeof result.count === "number" && Array.isArray(result.data) && result.data.length < result.count) dataUnavailable(`${operation}.incomplete`);
  return result;
}
