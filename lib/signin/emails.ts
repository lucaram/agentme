/**
 * Accounts made with a device key have no email until they add one. Supabase still needs an address,
 * so they get one only the server knows, on this domain: never shown, never sent to.
 */
export const DEVICE_LOGIN_DOMAIN = "device.agentme.app";
export const isDeviceLogin = (email: string | null | undefined) => Boolean(email?.endsWith(`@${DEVICE_LOGIN_DOMAIN}`));
/** The account's real email, or null. */
export const realEmail = (email: string | null | undefined) => (email && !isDeviceLogin(email) ? email : null);
