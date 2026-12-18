import { db } from "@/db";
import { loadCtx } from "@/lib/access";
import { getSession } from "@/lib/session";
import { buildPdf } from "@/lib/pdf-docs";

export async function GET(req: Request, { params }: { params: Promise<{ jv: string; type: string; id: string }> }) {
  const { jv, type, id } = await params;
  const s = await getSession();
  if (!s || (s.user.totpEnabled && !s.session.twoFactorPassed) || s.user.mustChangePassword) return new Response("Sign in first.", { status: 401 });
  const ctx = await loadCtx(db, s.user.id, jv);
  if (!ctx) return new Response("Not found", { status: 404 });
  const app = process.env.APP_URL ?? new URL(req.url).origin;
  try {
    const out = await buildPdf(ctx, type, id, { app, url: new URL(req.url) });
    if (!out) return new Response("Not found", { status: 404 });
    return new Response(new Uint8Array(out.buf), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${out.filename}"`, "Cache-Control": "private, no-store" } });
  } catch (e) {
    const msg = (e as Error).message;
    return new Response(/not found|permission|No access/i.test(msg) ? "Not found" : msg, { status: /not found|permission|No access/i.test(msg) ? 404 : 400 });
  }
}
