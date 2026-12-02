"use server";

import { revalidatePath } from "next/cache";
import { requireBusinessPermission } from "@/lib/business/access";
import { adminClient } from "@/lib/supabase/admin";
import { patchBusinessInfo } from "@/lib/business/profile";
import { conflictsFor } from "@/lib/business/readiness-server";
import { formatHours, readHoursText } from "@/lib/business/opening-hours";

/**
 * Two sources disagree: use the other one ("fix"), or keep things as they are ("keep": it isn't shown
 * again until one side changes). Checked again here, so only a disagreement that's still there is acted on.
 */
export async function resolveConflictAction(key: string, choice: "fix" | "keep"): Promise<{ error?: string; done?: string }> {
  const { agent } = await requireBusinessPermission("configure");
  if (agent.type !== "business") return { error: "Not found." };
  const conflict = (await conflictsFor(agent.id)).find((c) => c.key === String(key));
  if (!conflict) return { error: "This was already sorted." };
  const info = (agent.business_info ?? {}) as { hours_note?: string; dismissed_conflicts?: string[]; corrections?: { label: string; value: string }[] };
  if (choice === "keep") {
    await patchBusinessInfo(agent.id, { dismissed_conflicts: [...(info.dismissed_conflicts ?? []), conflict.key].slice(-50) });
    revalidatePath("/business");
    return { done: "Kept as it is." };
  }
  switch (conflict.kind) {
    case "hours_website": {
      const hours = readHoursText(conflict.other);
      if (!hours) return { error: "Couldn't read the website's hours. Set them in About." };
      await patchBusinessInfo(agent.id, { opening_hours: hours, hours: formatHours(hours, info.hours_note ?? "") });
      revalidatePath(`/u/${agent.handle}`);
      break;
    }
    case "address_website":
      await patchBusinessInfo(agent.id, { address: conflict.other, corrections: (info.corrections ?? []).filter((c) => !/^(business address|address)$/i.test(c.label.trim())) });
      revalidatePath(`/u/${agent.handle}`);
      break;
    case "pickup_closed":
      await adminClient().from("business_ordering").update({ pickup_same_as_opening: true, updated_at: new Date().toISOString() }).eq("agent_id", agent.id);
      break;
    case "delivery_closed":
      await adminClient().from("business_ordering").update({ delivery_same_as_pickup: true, updated_at: new Date().toISOString() }).eq("agent_id", agent.id);
      break;
  }
  revalidatePath("/business");
  return { done: "Updated." };
}
