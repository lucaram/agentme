import { redirect } from "next/navigation";

/** Lifestyle is now a card on What your agent knows about you: links to this page open it there. */
export default function LifestylePage() {
  redirect("/settings/about#lifestyle");
}
