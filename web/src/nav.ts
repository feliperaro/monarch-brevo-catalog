export type StepId = "connect" | "discover" | "run";

/** The brief's three parts (02.1, 02.2, 02.3), in order. */
export const STEPS: { id: StepId; label: string }[] = [
  { id: "connect", label: "1 Connect" },
  { id: "discover", label: "2 Explore catalog" },
  { id: "run", label: "3 Ask the agent" },
];
