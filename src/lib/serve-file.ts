import { createReadStream } from "fs";
import { stat } from "fs/promises";

/** Stream a local file with HTTP Range support (needed for seeking in <audio>). */
export async function serveFile(
  filePath: string,
  opts: { mimeType: string; rangeHeader: string | null; downloadName?: string; cache?: string },
): Promise<Response> {
  let size: number;
  try {
    size = (await stat(filePath)).size;
  } catch {
    return new Response(JSON.stringify({ error: "File not found" }), { status: 404, headers: { "Content-Type": "application/json" } });
  }

  const headers = new Headers({
    "Content-Type": opts.mimeType,
    "Accept-Ranges": "bytes",
    "Cache-Control": opts.cache ?? "private, max-age=300",
  });
  if (opts.downloadName) {
    const ascii = opts.downloadName.replace(/[^\w .()-]+/g, "_");
    headers.set("Content-Disposition", `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(opts.downloadName)}`);
  }

  const m = opts.rangeHeader?.match(/^bytes=(\d*)-(\d*)$/);
  if (m && size > 0) {
    const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2] || 0));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start <= end && start < size) {
      headers.set("Content-Length", String(end - start + 1));
      headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
      return new Response(createReadStream(filePath, { start, end }) as unknown as BodyInit, { status: 206, headers });
    }
    return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
  }

  headers.set("Content-Length", String(size));
  return new Response(createReadStream(filePath) as unknown as BodyInit, { status: 200, headers });
}
