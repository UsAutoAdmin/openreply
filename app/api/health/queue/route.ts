import { NextRequest, NextResponse } from "next/server";
import { getDMQueue } from "@/lib/queue/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Temporary diagnostic endpoint: dumps queue jobs so we can see why a job is
// stuck in the delayed state. Guarded by the webhook verify token.
export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get("token");
  if (!token || token !== process.env.WEBHOOK_VERIFY_TOKEN) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const queue = getDMQueue();
  const states = ["delayed", "waiting", "active", "failed", "completed"] as const;
  const out: Record<string, unknown[]> = {};
  for (const state of states) {
    const jobs = await queue.getJobs([state], 0, 10);
    out[state] = jobs.map((j) => ({
      id: j.id,
      name: j.name,
      data: j.data,
      attemptsMade: j.attemptsMade,
      delay: j.delay,
      runAt: j.delay ? new Date(j.timestamp + j.delay).toISOString() : null,
      timestamp: new Date(j.timestamp).toISOString(),
      processedOn: j.processedOn ? new Date(j.processedOn).toISOString() : null,
      finishedOn: j.finishedOn ? new Date(j.finishedOn).toISOString() : null,
      failedReason: j.failedReason ?? null,
      stacktrace: j.stacktrace?.slice(0, 1) ?? null,
      returnvalue: j.returnvalue ?? null,
    }));
  }
  return NextResponse.json(out);
}
