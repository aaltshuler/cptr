// A missing preference means all books. A saved empty list is deliberately
// empty and must never turn into an all-books import.
export type Selection = string[] | null;
export type Control =
  | { type: "status" }
  | { type: "save"; selection: Selection }
  | { type: "sync"; selection: Selection; dryRun: boolean; full?: boolean };
export type Job = {
  state: "running" | "done" | "failed";
  message: string;
};
export type ControlResult =
  { selection: Selection; destination: string; job?: Job } | { error: string };

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function isSelection(value: unknown): value is Selection {
  // Bound JSON replies well below Chrome's 1 MiB native-host frame limit.
  return (
    value === null ||
    (Array.isArray(value) &&
      value.length <= 50000 &&
      Array.from(value).every(
        (id) => typeof id === "string" && /^[A-Z0-9]{10}$/.test(id),
      ) &&
      new Set(value).size === value.length)
  );
}

export function isControl(value: unknown): value is Control {
  if (!record(value)) return false;
  const count = Object.keys(value).length;
  if (value.type === "status") return count === 1;
  if (!isSelection(value.selection)) return false;
  return (
    (value.type === "save" && count === 2) ||
    (value.type === "sync" &&
      typeof value.dryRun === "boolean" &&
      ("full" in value
        ? count === 4 && typeof value.full === "boolean"
        : count === 3))
  );
}

export function isControlResult(value: unknown): value is ControlResult {
  if (!record(value)) return false;
  if ("error" in value)
    return typeof value.error === "string" && Object.keys(value).length === 1;
  if (
    !isSelection(value.selection) ||
    typeof value.destination !== "string" ||
    !value.destination
  )
    return false;
  const job = value.job;
  return (
    Object.keys(value).every((key) =>
      ["selection", "destination", "job"].includes(key),
    ) &&
    (job === undefined ||
      (record(job) &&
        Object.keys(job).length === 2 &&
        (job.state === "running" ||
          job.state === "done" ||
          job.state === "failed") &&
        typeof job.message === "string"))
  );
}
