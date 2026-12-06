import type { NextRequest } from "next/server";
import { runBotRoute } from "@/lib/bot-internal/route";

export const POST = (req: NextRequest) => runBotRoute("confirm", req);
