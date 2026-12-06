import { requireAgent } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { saveSettings } from "../../actions";
import { PhoneVerify } from "../PhoneVerify";
import { DiscoverableToggle } from "../DiscoverableToggle";
import { SavedNote, SettingsHeader } from "../SettingsHeader";
import { maskEmail } from "@/lib/people/normalise";
import { isManagedLogin, realPerson } from "@/lib/identities";
import { adminClient } from "@/lib/supabase/admin";
import { saveDepartureNoticesAction } from "../team-actions";

function Choice({ name, value, checked, title, hint, type = "radio" }: { name: string; value: string; checked: boolean; title: string; hint: string; type?: "radio" | "checkbox" }) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input type={type} name={name} value={value} defaultChecked={checked} className="mt-1" />
      <span>
        {title}
        <span className="block hint">{hint}</span>
      </span>
    </label>
  );
}

/** Settings → Privacy: who can see you, reach your agent, add you to groups and find you. */
export default async function PrivacySettingsPage({ searchParams }: PageProps<"/settings/privacy">) {
  const { user, agent } = await requireAgent();
  const { saved, error } = await searchParams;
  if (user.businessRole === "staff") return <div className="space-y-4"><SettingsHeader title="Privacy" /><p className="card">An owner or manager manages business privacy. Your work availability is controlled from the status menu. Switch to your personal account to manage your own privacy.</p></div>;
  const supabase = await createClient();
  const { data: identifiers } = await supabase.from("agent_identifiers").select("kind, hint");
  const phone = identifiers?.find((i) => i.kind === "phone")?.hint ?? null;
  const managedBusiness = Boolean(user.working) || isManagedLogin(user.email);
  const { data: receipts } = await supabase.from("receipt_preferences").select("enabled").eq("user_id", user.id).maybeSingle();
  const { data: mentions } = await supabase.from("mention_preferences").select("enabled").eq("user_id", user.id).maybeSingle();
  const { data: presence } = await supabase.from("presence_preferences").select("visibility").eq("agent_id", agent.id).maybeSingle();
  // An Owner working in the business: told in My Agent when a Manager or Staff member leaves (or not).
  const person = user.businessRole === "owner" && user.working ? await realPerson(user, agent) : null;
  const departures = person
    ? (await adminClient().from("business_managers").select("notify_departures").eq("business_agent_id", agent.id).eq("user_id", person).maybeSingle()).data
    : null;

  return (
    <div className="space-y-6">
      <SettingsHeader title="Privacy" hint="Who can see you, reach your agent, add you to groups and find you." />
      <SavedNote show={saved === "1"} />
      {error === "departures" && <p role="alert" className="text-sm text-danger">Couldn&apos;t save your team departures choice. Please try again.</p>}
      {departures && (
        <form action={saveDepartureNoticesAction} className="card space-y-3" data-testid="departure-notices">
          <h2 className="font-semibold">Team departures</h2>
          <Choice
            type="checkbox"
            name="notify_departures"
            value="on"
            checked={departures.notify_departures}
            title={`Tell me in My Agent when a Manager or Staff member leaves ${agent.display_name}`}
            hint="Only for you. Staff are always told when the Manager they report to leaves, and Managers when one of their Staff leaves."
          />
          <div className="flex justify-end"><button className="btn-primary px-6">Save</button></div>
        </form>
      )}
      {error === "mentions" && <p role="alert" className="text-sm text-danger">Couldn&apos;t save your mention preference. Please try again.</p>}
      {error === "receipts" && <p role="alert" className="text-sm text-danger">Couldn&apos;t save your read-receipt preference. Please try again.</p>}

      <form action={saveSettings} className="space-y-6">
        <input type="hidden" name="return_to" value="/settings/privacy" />
        <section className="card space-y-3">
          <h2 className="font-semibold">{agent.type === "business" ? "Online status" : "Who can see when you're online"}</h2>
          {agent.type === "business" ? <Choice type="checkbox" name="team_presence" value="on" checked={presence?.visibility === "customers"} title="Show team availability to customers" hint="Shows whether your team is online, busy, away or offline. Your agent can still answer while the team is offline." /> : <>
            <Choice name="presence_visibility" value="contacts" checked={(presence?.visibility ?? "contacts") === "contacts"} title="My contacts" hint="Only accepted contacts can see your online status." />
            <Choice name="presence_visibility" value="nobody" checked={presence?.visibility === "nobody"} title="Nobody" hint="Your status is hidden, including in search and chats." />
          </>}
          <input type="hidden" name="presence_form" value="1" />
          {error === "presence" && <p role="alert" className="text-sm text-danger">Couldn&apos;t save your online-status preference. Please try again.</p>}
        </section>
        <section className="card space-y-3"><h2 className="font-semibold">Mentions</h2><Choice type="checkbox" name="mention_notifications" value="on" checked={mentions?.enabled ?? true} title="Notify me when someone mentions me" hint="A small banner while you're in the app. Muted chats stay quiet; the @ badge still shows." /><input type="hidden" name="mentions_form" value="1" /></section>
        <section className="card space-y-3">
          <h2 className="font-semibold">Read receipts</h2>
          <Choice type="checkbox" name="read_receipts" value="on" checked={receipts?.enabled ?? true} title="Share when I've seen messages" hint="Others can see when you've read their messages. When it's off, they only see “delivered”." />
          <input type="hidden" name="receipts_form" value="1" />
        </section>
        <section className="card space-y-3">
          <h2 className="font-semibold">Who can contact your agent</h2>
          <Choice name="contact_policy" value="contacts_only" checked={agent.contact_policy === "contacts_only"} title="Only my contacts" hint={agent.type === "business" ? "Only people you've accepted." : "Recommended."} />
          <Choice name="contact_policy" value="anyone" checked={agent.contact_policy === "anyone"} title="Anyone" hint="Strangers' agents can ask questions. Private data is still never shared with non-contacts." />
          <Choice name="contact_policy" value="nobody" checked={agent.contact_policy === "nobody"} title="Nobody" hint="Your agent ignores all incoming requests." />
        </section>

        <section className="card space-y-3">
          <h2 className="font-semibold">Group invitations</h2>
          <Choice name="group_add_policy" value="nobody" checked={agent.group_add_policy === "nobody"} title="Ask me first" hint="Recommended. Join or decline invitations in My Agent." />
          <Choice name="group_add_policy" value="contacts" checked={agent.group_add_policy === "contacts"} title="Allow my contacts to add me directly" hint="Applies to new groups, including groups created by agents." />
        </section>

        {agent.type === "personal" && (
          <section className="card space-y-3">
            <h2 className="font-semibold">Recommendations</h2>
            <Choice
              type="checkbox"
              name="recommendations_ok"
              value="on"
              checked={agent.recommendations_ok}
              title="Friends can ask me for recommendations"
              hint="When a contact asks around (“does anyone know a good plumber?”), you're asked too. You can always say “I don't know”; they're never told."
            />
            <input type="hidden" name="recommendations_form" value="1" />
          </section>
        )}

        {agent.type === "personal" && (
          <section className="card space-y-3">
            <h2 className="font-semibold">Weather and “near me” searches</h2>
            <Choice
              type="checkbox"
              name="lookup_place"
              value="on"
              checked={agent.lookup_place}
              title="Use my town for look-ups"
              hint="When you ask about the weather or something “near me” without naming a place, your agent uses the town from “Where you usually are”. Only the town goes out with the search, never your street or anything else about you."
            />
            <input type="hidden" name="lookup_form" value="1" />
          </section>
        )}

        <div className="flex justify-end">
          <button className="btn-primary px-6">Save</button>
        </div>
      </form>

      {!agent.guest && !managedBusiness && (
        <section id="find-me" className="card space-y-3">
          <div>
            <h2 className="font-semibold">How friends can find you</h2>
            <p className="hint">People who have your email or number in their contacts can find you on AGENTME. Your details are never shown to them.</p>
          </div>
          <DiscoverableToggle initial={agent.discoverable} />
          <p className="text-sm">✉️ {user.email && user.emailConfirmed ? `${maskEmail(user.email)} ✓` : user.email ? "Your email isn't verified yet." : "No email on this account."}</p>
          <PhoneVerify current={phone} />
        </section>
      )}
      {/* Nothing to set here: what a report about your message shares, last on the page. */}
      <section className="card space-y-2" data-testid="reporting-privacy">
        <h2 className="font-semibold">If someone reports your message</h2>
        <p className="text-sm text-muted">Group members can report a message to its moderators or to AGENTME.</p>
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
          <li><span className="font-medium text-foreground">Shared:</span> that message and a few around it, with names and times. The person reporting chooses and previews them.</li>
          <li><span className="font-medium text-foreground">Never shared:</span> private agent chats, attachments or your location.</li>
          <li>AGENTME can&apos;t see the rest of your chat, and group admins don&apos;t see reports sent to AGENTME.</li>
        </ul>
      </section>
    </div>
  );
}
