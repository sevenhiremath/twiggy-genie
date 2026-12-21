import {
  handleMcpMethodNotAllowed,
  handleMcpOptions,
  handleMcpPost,
} from "@/lib/mcp/http-handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request): Promise<Response> {
  return handleMcpPost(req);
}

export async function OPTIONS(req: Request): Promise<Response> {
  return handleMcpOptions(req);
}

export async function GET(): Promise<Response> {
  return handleMcpMethodNotAllowed();
}

export async function DELETE(): Promise<Response> {
  return handleMcpMethodNotAllowed();
}
