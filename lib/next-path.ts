/**
 * Only same-site paths ("/join/abc"), never "//evil.com" or full URLs. No backslashes or control
 * characters anywhere either: browsers drop tabs and newlines and read "\" as "/", so "/\t/evil.com"
 * would become "//evil.com".
 */
export function safeNext(next: unknown, fallback = "/chats"): string {
  const value = typeof next === "string" ? next : "";
  return value.startsWith("/") && !value.startsWith("//") && !/[\\\u0000-\u001f\u007f]/.test(value) ? value : fallback;
}
