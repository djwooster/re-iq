/** The real setup's steps. A plain module, so the server page and the client frame both read it. */
export const SETUP_STEPS = [
  { id: "properties", label: "Upload reports", title: "Add reports", hint: "" },
  { id: "review", label: "Review", title: "Review what we read", hint: "Nothing counts toward your numbers until you confirm it." },
] as const;

export type SetupStep = (typeof SETUP_STEPS)[number]["id"];
