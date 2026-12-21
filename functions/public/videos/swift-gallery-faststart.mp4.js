export async function onRequest(context) {
  const { request, env, next } = context;
  if (request.method !== "GET" && request.method !== "HEAD") return next();

  const asset = await env.ASSETS.fetch(request);
  if (!asset.ok) return asset;
  const headers = new Headers(asset.headers);
  headers.set("Accept-Ranges", "bytes");
  if (request.method === "HEAD") return new Response(null, { status: asset.status, headers });
  if (!request.headers.has("Range")) return new Response(asset.body, { status: asset.status, statusText: asset.statusText, headers });

  const bytes = new Uint8Array(await asset.arrayBuffer());
  const size = bytes.byteLength;
  const ifRange = request.headers.get("If-Range");
  if (ifRange && ifRange !== asset.headers.get("ETag") && ifRange !== asset.headers.get("Last-Modified")) {
    headers.delete("Content-Range");
    headers.set("Content-Length", String(size));
    return new Response(bytes, { status: asset.status, statusText: asset.statusText, headers });
  }
  const rangeHeader = request.headers.get("Range");
  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader || "");
  if (!match || size === 0) {
    return new Response(null, {
      status: 416,
      headers: { "Accept-Ranges": "bytes", "Content-Range": `bytes */${size}`, "Content-Length": "0" },
    });
  }

  let start;
  let end;
  if (match[1] === "") {
    const suffixLength = Number(match[2]);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
      return new Response(null, { status: 416, headers: { "Accept-Ranges": "bytes", "Content-Range": `bytes */${size}`, "Content-Length": "0" } });
    }
    start = Math.max(0, size - suffixLength);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === "" ? size - 1 : Number(match[2]);
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || start >= size) {
    return new Response(null, { status: 416, headers: { "Accept-Ranges": "bytes", "Content-Range": `bytes */${size}`, "Content-Length": "0" } });
  }
  end = Math.min(end, size - 1);

  headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
  headers.set("Content-Length", String(end - start + 1));
  return new Response(bytes.slice(start, end + 1), { status: 206, headers });
}
