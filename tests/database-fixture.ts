import { createClient } from "@supabase/supabase-js";
import { vi } from "vitest";

/** Real Supabase query builders, with all HTTP intercepted. Never contacts a database. */
export function databaseFixture(...responses: (Response | Error)[]) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => {
    const next = responses.shift();
    if (!next) throw new Error("Unexpected database request in test");
    if (next instanceof Error) throw next;
    return next;
  });
  const client = createClient("http://127.0.0.1:1", "test-key", {
    global: { fetch }, auth: { persistSession: false, autoRefreshToken: false },
  });
  return { client, fetch };
}

export const reply = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...headers } });

export const failure = () => reply({ code: "XX000", message: "private financial value and resident@example.test", details: "secret payload" }, 500);
