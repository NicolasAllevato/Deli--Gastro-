import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/utils/db/admin";
import { guardAdmin } from "@/lib/auth/adminGuard";
import { TEST_PHONE } from "@/lib/agent/settings";

const LIST_LIMIT = 50;

/** Conversaciones recientes con el último mensaje y el nombre del cliente. */
export async function GET(req: NextRequest) {
  const denied = await guardAdmin(req, 120);
  if (denied) return denied;

  const db = createAdminClient();
  const { data: conversations } = await db
    .from("wa_conversations")
    .select("*")
    .neq("client_phone", TEST_PHONE)
    // Un chat que inició el local (todavía sin mensajes del cliente) va al final, no arriba de todo.
    .order("last_inbound_at", { ascending: false, nullsFirst: false })
    .limit(LIST_LIMIT);
  const list = conversations ?? [];
  if (list.length === 0) return NextResponse.json([]);

  const clientIds = [...new Set(list.map((c) => c.client_id).filter((id): id is string => Boolean(id)))];
  const [{ data: clients }, { data: messages }] = await Promise.all([
    clientIds.length > 0 ? db.from("clients").select("id, name").in("id", clientIds) : Promise.resolve({ data: [] }),
    db
      .from("wa_messages")
      // «*» y no la lista de columnas: `sender` no existe hasta aplicar la 0054.
      .select("*")
      .in("conversation_id", list.map((c) => c.id))
      .order("created_at", { ascending: false })
      .limit(LIST_LIMIT * 5),
  ]);

  const names = new Map((clients ?? []).map((c) => [c.id, c.name]));
  const lastByConversation = new Map<string, { direction: string; text: string; at: string; sender: string | null }>();
  for (const m of messages ?? []) {
    if (!lastByConversation.has(m.conversation_id)) {
      lastByConversation.set(m.conversation_id, {
        direction: m.direction,
        text: m.body ?? (m.type === "audio" ? "🎤 Audio" : "Mensaje"),
        at: m.created_at,
        sender: m.sender ?? null,
      });
    }
  }

  return NextResponse.json(
    list.map((c) => ({
      id: c.id,
      phone: c.client_phone,
      name: (c.client_id && names.get(c.client_id)) || c.contact_name || c.client_phone,
      humanTakeover: c.human_takeover,
      botPausedUntil: c.bot_paused_until ?? null,
      lastInboundAt: c.last_inbound_at,
      last: lastByConversation.get(c.id) ?? null,
    })),
  );
}
