import { connect as connectSftp } from "edgeport/sftp";

interface Env {
  SFTP_PASSWORD: string;
  BRIDGE_API_TOKEN: string;
}

const SFTP_HOST = "198.244.200.152";
const SFTP_PORT = 2022;
const SFTP_USERNAME = "islamgaliev.maksim12@gmail.com.1e8d7fa2";

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    }
  });
}

function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const aa = enc.encode(a);
  const bb = enc.encode(b);
  let diff = aa.length ^ bb.length;
  const length = Math.max(aa.length, bb.length);
  for (let i = 0; i < length; i++) diff |= (aa[i] ?? 0) ^ (bb[i] ?? 0);
  return diff === 0;
}

function authorized(request: Request, env: Env): boolean {
  if (!env.BRIDGE_API_TOKEN) return false;
  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer ")) return false;
  return constantTimeEqual(header.slice(7), env.BRIDGE_API_TOKEN);
}

function safePath(value: string | null): string {
  const path = value || ".";
  if (path.length > 1024 || path.includes("\0")) {
    throw new Error("Invalid path");
  }
  return path;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true, service: "mcserverhost-bridge", mode: "read-only" });
    }

    if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
    if (url.pathname !== "/v1/sftp/list" && url.pathname !== "/v1/sftp/read") {
      return json({ error: "Not found" }, 404);
    }
    if (!authorized(request, env)) return json({ error: "Unauthorized" }, 401);
    if (!env.SFTP_PASSWORD || !env.BRIDGE_API_TOKEN) {
      return json({ error: "Server secrets are not configured" }, 503);
    }

    let path: string;
    try {
      path = safePath(url.searchParams.get("path"));
    } catch {
      return json({ error: "Invalid path" }, 400);
    }

    // The first read endpoint is deliberately limited to this small,
    // non-secret configuration file. Expand the allowlist only when needed.
    if (url.pathname === "/v1/sftp/read" && path !== "server.properties") {
      return json({ error: "For now, only server.properties can be read" }, 403);
    }

    try {
      await using sftp = await connectSftp({
        hostname: SFTP_HOST,
        port: SFTP_PORT,
        username: SFTP_USERNAME,
        password: env.SFTP_PASSWORD
      });

      if (url.pathname === "/v1/sftp/list") {
        const entries = await sftp.list(path);
        return json({
          ok: true,
          path,
          entries: entries.map((entry) => ({
            name: entry.filename,
            size: entry.attrs.size ?? null,
            permissions: entry.attrs.permissions ?? null,
            modifiedAt: entry.attrs.mtime ?? null
          }))
        });
      }

      const content = await sftp.readText(path);
      if (content.length > 16_384) {
        return json({ error: "File is larger than the read limit" }, 413);
      }
      return json({ ok: true, path, content });
    } catch (error) {
      // Never include credentials or raw connection details in the response.
      const message = error instanceof Error ? error.message : "SFTP operation failed";
      const safeMessage = /auth|password|permission/i.test(message)
        ? "SFTP authentication or permission failed"
        : /timeout/i.test(message)
          ? "SFTP connection timed out"
          : "SFTP connection or file operation failed";
      return json({ error: safeMessage }, 502);
    }
  }
};
