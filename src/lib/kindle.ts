import { spawn } from "node:child_process";
import { once } from "node:events";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

// The book title is a single literal argument, even for a pasted shell command.
export function kindleArguments(query: string): string[] {
  const input = query.trim().replace(/^cptr\s+kindle\s+/i, "");
  const match = input.match(/^(?:(.+)\s+)?new((?:\s+--(?:dry-run|full))*)$/i);
  const flags = match?.[2].toLowerCase().match(/\S+/g) ?? [];
  const title = match?.[1]
    ?.trim()
    .replace(/^(["'])(.*)\1$/, "$2")
    .trim();
  if (
    !match ||
    new Set(flags).size !== flags.length ||
    (title !== undefined && (!title || /(?:^|\s)-\S|^-/.test(title)))
  )
    throw new Error(
      "Enter new or <book> new. Add --dry-run to preview or --full to recheck every book in scope.",
    );
  return title
    ? ["kindle", title, "new", ...flags]
    : ["kindle", "new", ...flags];
}

export async function importKindle(
  query: string,
  root: string,
  onProgress: (message: string) => void,
  executable = join(homedir(), ".local", "bin", "cptr"),
): Promise<string> {
  const child = spawn(executable, kindleArguments(query), {
    env: { ...process.env, CPTR_DIR: root },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let summary = "";
  let problem = "";
  createInterface({ input: child.stdout }).on("line", (line) => {
    if (line.trim()) summary = line.trim();
  });
  createInterface({ input: child.stderr }).on("line", (line) => {
    if (line.startsWith("Progress: ")) onProgress(line.slice(10));
    else if (line.trim()) problem = line.trim();
  });

  // Keep the no-view command alive for the whole import, including large libraries.
  const [code] = await once(child, "close").catch(
    (err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT" || err.code === "EACCES")
        throw new Error(
          "Run npm run setup from companion/kindle to install cptr.",
        );
      throw err;
    },
  );
  if (code !== 0)
    throw new Error(problem || "The Kindle import was interrupted.");
  if (!summary)
    throw new Error(
      "The Kindle importer returned no result. Check your cptr installation.",
    );
  return summary;
}
