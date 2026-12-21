import { connect as connectSftp } from "edgeport/sftp";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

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

async function listDirectory(env: Env, path: string) {
  await using sftp = await connectSftp({
    hostname: SFTP_HOST,
    port: SFTP_PORT,
    username: SFTP_USERNAME,
    password: env.SFTP_PASSWORD
  });
  const entries = await sftp.list(path);
  return entries.map((entry) => ({
    name: entry.filename,
    size: entry.attrs.size ?? null,
    permissions: entry.attrs.permissions ?? null,
    modifiedAt: entry.attrs.mtime ?? null
  }));
}

async function readServerProperties(env: Env) {
  await using sftp = await connectSftp({
    hostname: SFTP_HOST,
    port: SFTP_PORT,
    username: SFTP_USERNAME,
    password: env.SFTP_PASSWORD
  });
  const content = await sftp.readText("server.properties");
  if (content.length > 16_384) throw new Error("File is larger than the read limit");
  return content;
}

function createMcpServer(env: Env) {
  const server = new McpServer({
    name: "mcserverhost-minecraft",
    version: "1.0.0"
  });

  server.registerTool(
    "list_server_files",
    {
      description: "List files and folders in the Minecraft server directory over SFTP. Read-only. The path is relative to the SFTP account root; use '.' for the root.",
      inputSchema: {
        path: z.string().max(256).default(".").describe("Directory path relative to the SFTP account root; use '.' for the root")
      }
    },
    async ({ path }) => {
      try {
        const safe = safePath(path);
        const entries = await listDirectory(env, safe);
        return {
          content: [{ type: "text", text: JSON.stringify({ ok: true, path: safe, entries }, null, 2) }]
        };
      } catch {
        return {
          isError: true,
          content: [{ type: "text", text: "Could not list the requested server directory. Check SFTP connectivity and path permissions." }]
        };
      }
    }
  );

  server.registerTool(
    "read_server_properties",
    {
      description: "Read the Minecraft server.properties configuration file. This tool cannot read any other file and does not modify the server.",
      inputSchema: {}
    },
    async () => {
      try {
        const content = await readServerProperties(env);
        return {
          content: [{ type: "text", text: content }]
        };
      } catch {
        return {
          isError: true,
          content: [{ type: "text", text: "Could not read server.properties. Check SFTP connectivity and file permissions." }]
        };
      }
    }
  );

  return server;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true, service: "mcserverhost-bridge", mode: "read-only" });
    }

    if (url.pathname === "/mcp") {
      if (!authorized(request, env)) return json({ error: "Unauthorized" }, 401);
      if (!env.SFTP_PASSWORD || !env.BRIDGE_API_TOKEN) {
        return json({ error: "Server secrets are not configured" }, 503);
      }
      const handler = createMcpHandler(() => createMcpServer(env));
      return handler(request, env, ctx);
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
      if (url.pathname === "/v1/sftp/list") {
        const entries = await listDirectory(env, path);
        return json({ ok: true, path, entries });
      }

      const content = await readServerProperties(env);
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
