// Keep the notebook's raw markup and URLs out of the picker. Only the
// image identifier can vary in a request for a Kindle shelf thumbnail.
const directory = "https://m.media-amazon.com/images/I/";
const thumbnail = "._SY160.jpg";

export function isCoverId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9+-]{5,40}$/.test(value);
}

export function parseCoverId(src: string | null): string | undefined {
  if (!src?.startsWith(directory) || !src.endsWith(thumbnail)) return;
  const id = src
    .slice(directory.length, -thumbnail.length)
    .replace(/%2B/gi, "+");
  if (isCoverId(id)) return id;
}

export function coverUrl(id?: string): string | undefined {
  if (isCoverId(id)) return directory + id + thumbnail;
}
