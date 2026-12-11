export function header(msg, name) {
  const v = msg.properties.headers?.[name];
  if (!v) return "";
  return Buffer.isBuffer(v) ? v.toString() : String(v);
}
