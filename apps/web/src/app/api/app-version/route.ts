import { env } from "@/shared/config";

export const dynamic = "force-dynamic";

/** A tiny web-only request: checking a deployment never wakes the API or database. */
export function GET() {
  return Response.json(
    { version: env.NEXT_PUBLIC_APP_BUILD_ID },
    {
      headers: {
        "Cache-Control": "no-store",
        "CDN-Cache-Control": "no-store",
        "Vercel-CDN-Cache-Control": "no-store",
      },
    },
  );
}
