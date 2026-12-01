import "server-only";
import { randomBytes } from "node:crypto";
import type { AuthenticationResponseJSON, PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/server";
import { adminClient } from "@/lib/supabase/admin";
import { asJson } from "@/lib/data/json";
import { checkSignature, signingOptions } from "@/lib/passkeys/webauthn";
import { approvalChallenge, mandateHash, mandateProblem, type CartMandate } from "./cart";

/**
 * AP2 cart mandates, stored: created when an order is ready to approve, signed with the person's
 * passkey, checked in full whenever it's relied on, and used once.
 */
const TTL_MS = 10 * 60_000;

type MandateRow = { id: string; user_id: string; buyer_agent_id: string | null; merchant_agent_id: string | null; contents: unknown; hash: string; nonce: string; status: string; credential_id: string | null; signature: unknown; expires_at: string; used_at: string | null };

/** A mandate to approve (expires in 10 minutes unless the cart says sooner). */
export async function createMandate(userId: string, mandate: CartMandate): Promise<{ id: string } | { error: string }> {
  const problem = mandateProblem(mandate);
  if (problem) return { error: problem };
  const expires = Math.min(Date.parse(mandate.contents.cart_expiry) || Infinity, Date.now() + TTL_MS);
  const { data, error } = await adminClient().from("mandates").insert({
    user_id: userId, buyer_agent_id: mandate.buyer.agent_id, merchant_agent_id: mandate.merchant.agent_id,
    contents: asJson(mandate), hash: mandateHash(mandate), nonce: randomBytes(16).toString("base64url"),
    expires_at: new Date(expires).toISOString(),
  }).select("id").single();
  if (error || !data) return { error: "Couldn't prepare the approval. Please try again." };
  return { id: data.id };
}

async function load(mandateId: string): Promise<MandateRow | null> {
  const { data } = await adminClient().from("mandates").select("*").eq("id", mandateId).maybeSingle();
  return data as MandateRow | null;
}

/** The passkey prompt for approving this mandate (only its owner, only while it's waiting). */
export async function approvalOptions(userId: string, mandateId: string): Promise<PublicKeyCredentialRequestOptionsJSON | { error: string }> {
  const m = await load(mandateId);
  if (!m || m.user_id !== userId) return { error: "Not found." };
  if (m.status !== "pending" || Date.parse(m.expires_at) < Date.now()) return { error: "This approval has expired. Please start again." };
  return signingOptions(userId, approvalChallenge(m.hash, m.nonce), m.id);
}

/** The passkey's answer: checked, then kept with the mandate as proof of what was approved. */
export async function approveMandate(userId: string, mandateId: string, response: AuthenticationResponseJSON): Promise<{ ok: true } | { ok: false; reason: string }> {
  const m = await load(mandateId);
  if (!m || m.user_id !== userId) return { ok: false, reason: "Not found." };
  if (m.status !== "pending" || Date.parse(m.expires_at) < Date.now()) return { ok: false, reason: "This approval has expired. Please start again." };
  if (mandateHash(m.contents) !== m.hash) return { ok: false, reason: "This approval was changed." };
  const signed = await checkSignature(userId, response, approvalChallenge(m.hash, m.nonce), { fresh: true, mandateId: m.id });
  if (!signed.ok) return signed;
  const { data } = await adminClient().from("mandates").update({ status: "signed", credential_id: signed.credentialId, signature: asJson(response), signed_at: new Date().toISOString() }).eq("id", m.id).eq("status", "pending").select("id");
  return data?.length ? { ok: true } : { ok: false, reason: "This approval was already used." };
}

export type MandateCheck = { ok: true; mandate: CartMandate } | { ok: false; reason: string };

/**
 * Before relying on a mandate (paying, sending the order): signed, not expired, not used, unchanged
 * since it was signed (its fingerprint recomputed), the signature re-checked against the person's
 * passkey, and about what we expect (this business, this buyer, this total).
 */
export async function checkMandate(mandateId: string, expect: { merchantAgentId?: string | null; buyerAgentId?: string | null; total?: number; currency?: string }): Promise<MandateCheck> {
  const m = await load(mandateId);
  if (!m) return { ok: false, reason: "No such approval." };
  if (m.status === "used" || m.used_at) return { ok: false, reason: "This approval was already used." };
  if (m.status !== "signed") return { ok: false, reason: "This hasn't been approved." };
  if (Date.parse(m.expires_at) < Date.now()) return { ok: false, reason: "This approval has expired." };
  if (mandateHash(m.contents) !== m.hash) return { ok: false, reason: "This approval was changed after it was signed." };
  const mandate = m.contents as CartMandate;
  const problem = mandateProblem(mandate);
  if (problem) return { ok: false, reason: problem };
  if (expect.merchantAgentId !== undefined && (m.merchant_agent_id !== expect.merchantAgentId || mandate.merchant.agent_id !== expect.merchantAgentId)) return { ok: false, reason: "This approval is for a different business." };
  if (expect.buyerAgentId !== undefined && (m.buyer_agent_id !== expect.buyerAgentId || mandate.buyer.agent_id !== expect.buyerAgentId)) return { ok: false, reason: "This approval is for someone else." };
  if (expect.total !== undefined && mandate.total_amount !== expect.total) return { ok: false, reason: "The total doesn't match what was approved." };
  if (expect.currency !== undefined && mandate.currency !== expect.currency) return { ok: false, reason: "The currency doesn't match what was approved." };
  const signed = await checkSignature(m.user_id, m.signature as AuthenticationResponseJSON, approvalChallenge(m.hash, m.nonce), { fresh: false });
  if (!signed.ok || signed.credentialId !== m.credential_id) return { ok: false, reason: "The signature doesn't match." };
  return { ok: true, mandate };
}

/** Use a checked mandate, once: only one caller can ever succeed. */
export async function spendMandate(mandateId: string): Promise<boolean> {
  const now = new Date().toISOString();
  const { data } = await adminClient().from("mandates").update({ status: "used", used_at: now }).eq("id", mandateId).eq("status", "signed").is("used_at", null).gt("expires_at", now).select("id");
  return Boolean(data?.length);
}
