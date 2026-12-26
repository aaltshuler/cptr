// meta.json schema v1.

const CAPTURE_KINDS = [
  "screenshot",
  "region",
  "webpage",
  "pdf",
  "clipboard",
  "selection",
] as const;
export type CaptureKind = (typeof CAPTURE_KINDS)[number];

/** Where a capture's text came from: the selection API, the clipboard, a
 * live tab's DOM, a PDF's text layer, or text recognized in an image. */
export type TextMethod =
  "raycast" | "pasteboard" | "dom" | "pdfjs" | "ocr" | LegacyTextMethod;

/** Written by versions before 0.1; still read, never written. `pdfkit` text
 * came from an older PDF engine and is re-extracted by Reprocess Captures. */
export type LegacyTextMethod = "pdfkit" | "vision-document" | "ax";

export interface SourceInfo {
  app?: string;
  appName?: string;
  windowTitle?: string;
  url?: string;
  file?: string;
}

export interface GeometryInfo {
  display: number;
  rect: [number, number, number, number];
  scale: number;
}

export interface TextEntities {
  urls: string[];
  emails: string[];
  phones: string[];
}

export interface TextInfo {
  status: "pending" | "done" | "none";
  chars?: number;
  method?: TextMethod;
  entities?: TextEntities;
}

export interface CaptureMeta {
  v: number;
  id: string;
  kind: CaptureKind;
  created: string; // ISO8601 ms + local offset, e.g. 2026-07-16T14:32:01.412+03:00
  sha256: string;
  source: SourceInfo;
  geometry?: GeometryInfo;
  text: TextInfo;
  ai?: { title?: string; tags?: string[] };
  tags: string[];
  group?: string;
}

export const BUNDLE_ID_RE =
  /^\d{4}-\d{2}-\d{2}\/\d{6}-[0-9a-f]{4}(?:-(?:[2-9]|[1-9]\d+))?$/;

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Check the fields used by the UI and reprocessor. Never let a sidecar
 * redirect an edit to another capture. Leave legacy methods and extra
 * metadata intact when the bundle is written back. */
export function parseMeta(raw: string, id: string): CaptureMeta {
  const value: unknown = JSON.parse(raw);
  if (!isMetaFor(value, id))
    throw new Error(`Invalid capture metadata for ${id}`);
  return value;
}

function isMetaFor(value: unknown, id: string): value is CaptureMeta {
  if (!record(value) || !record(value.source) || !record(value.text))
    return false;
  const { source, text } = value;
  return (
    value.v === 1 &&
    value.id === id &&
    BUNDLE_ID_RE.test(id) &&
    CAPTURE_KINDS.some((kind) => kind === value.kind) &&
    typeof value.created === "string" &&
    Number.isFinite(Date.parse(value.created)) &&
    typeof value.sha256 === "string" &&
    /^[a-f0-9]{64}$/i.test(value.sha256) &&
    Array.isArray(value.tags) &&
    value.tags.every((tag) => typeof tag === "string") &&
    (value.group === undefined || typeof value.group === "string") &&
    ["app", "appName", "windowTitle", "url", "file"].every(
      (key) => source[key] === undefined || typeof source[key] === "string",
    ) &&
    (text.status === "pending" ||
      text.status === "done" ||
      text.status === "none") &&
    (text.method === undefined || typeof text.method === "string") &&
    (text.chars === undefined ||
      (Number.isSafeInteger(text.chars) && Number(text.chars) >= 0))
  );
}

/** Local time with its UTC offset: "2026-07-16T14:32:01.412+03:00". */
export function isoWithOffset(date: Date): string {
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  const offsetMin = -date.getTimezoneOffset();
  const sign = offsetMin >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMin);
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `.${pad(date.getMilliseconds(), 3)}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}
