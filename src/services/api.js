import crypto from "node:crypto";
import https from "node:https";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { env } from "../config/env.js";
import { getApiConfig, recordApiDelivery } from "../database/api.js";

const ALLOWED_EVENTS = new Set([
  "member.join",
  "member.leave",
  "message.delete",
  "message.update",
  "channel.create",
  "channel.delete",
  "role.create",
  "role.delete"
]);
const FREE_EVENTS = new Set(["member.join", "member.leave"]);

function decryptSecret(value) {
  if (!env.botStatsSecret || typeof value !== "string") throw new Error("No se pudo descifrar el secreto de integración.");
  const parts = value.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") throw new Error("Formato de secreto cifrado no válido.");
  const key = crypto.createHash("sha256").update("NEXUS_API_WEBHOOK_SECRET:v1:" + env.botStatsSecret).digest();
  const iv = Buffer.from(parts[1], "base64url");
  const encrypted = Buffer.from(parts[2], "base64url");
  if (iv.length !== 12 || encrypted.length < 17) throw new Error("Secreto cifrado incompleto.");
  const tag = encrypted.subarray(encrypted.length - 16);
  const ciphertext = encrypted.subarray(0, encrypted.length - 16);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

function isPublicAddress(address) {
  const version = isIP(address);
  if (version === 4) {
    const octets = address.split(".").map(Number);
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && (b === 168 || b === 0 || (b === 0 && octets[2] === 0))) return false;
    if (a === 198 && (b === 18 || b === 19 || b === 51)) return false;
    if (a === 203 && b === 0 && octets[2] === 113) return false;
    return true;
  }
  if (version === 6) {
    const value = address.toLowerCase();
    if (value.startsWith("::ffff:") || value === "::" || value === "::1") return false;
    if (!/^[23]/.test(value)) return false;
    if (value.startsWith("2001:db8:") || value.startsWith("2001:10:")) return false;
    return true;
  }
  return false;
}

async function resolvePublicEndpoint(rawUrl) {
  const url = new URL(rawUrl);
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) {
    throw new Error("El destino debe ser una URL HTTPS pública en el puerto 443.");
  }
  const host = url.hostname.toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || isIP(host)) {
    throw new Error("El destino no puede ser una dirección local o IP directa.");
  }
  const addresses = await lookup(host, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(item => !isPublicAddress(item.address))) {
    throw new Error("El destino resuelve a una dirección no pública.");
  }
  return { url, address: addresses[0] };
}

function postPinned(endpoint, body, headers) {
  return new Promise((resolve, reject) => {
    const { url, address } = endpoint;
    const request = https.request(url, {
      method: "POST",
      headers,
      timeout: 10000,
      servername: url.hostname,
      rejectUnauthorized: true,
      lookup: (_hostname, options, callback) => {
        if (options?.all) callback(null, [address]);
        else callback(null, address.address, address.family);
      }
    }, response => {
      response.resume();
      response.once("end", () => resolve(response.statusCode || 0));
    });
    request.once("timeout", () => request.destroy(new Error("Tiempo de espera agotado.")));
    request.once("error", reject);
    request.end(body);
  });
}

async function deliver(webhook, eventName, guild, data) {
  const started = Date.now();
  let httpStatus = null;
  let errorMessage = "";
  let status = "failed";
  try {
    const endpoint = await resolvePublicEndpoint(webhook.url);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const eventId = crypto.randomUUID();
    const body = JSON.stringify({
      id: eventId,
      event: eventName,
      created_at: new Date().toISOString(),
      guild: { id: guild.id, name: guild.name },
      data
    });
    const secret = decryptSecret(webhook.secretEncrypted);
    const signature = crypto.createHmac("sha256", secret).update(timestamp + "." + body).digest("hex");
    httpStatus = await postPinned(endpoint, body, {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(body),
      "User-Agent": "NEXUS-BOT-Webhook/1.0",
      "X-Nexus-Event": eventName,
      "X-Nexus-Delivery": eventId,
      "X-Nexus-Timestamp": timestamp,
      "X-Nexus-Signature": "sha256=" + signature
    });
    if (httpStatus >= 200 && httpStatus < 300) status = "delivered";
    else errorMessage = "El destino respondió HTTP " + httpStatus + ".";
  } catch (error) {
    errorMessage = error instanceof Error ? error.message : "Error de entrega desconocido.";
  }
  await recordApiDelivery({
    guildId: guild.id,
    webhookId: webhook.id,
    eventName,
    status,
    httpStatus,
    errorMessage,
    durationMs: Date.now() - started
  }).catch(error => console.error("[API] No se pudo guardar el registro de entrega:", error));
  if (status !== "delivered") console.warn(`[API] Entrega fallida (${eventName}) en ${guild.id}: ${errorMessage}`);
}

export async function dispatchApiEvent(eventName, guild, data = {}) {
  if (!guild?.id || !ALLOWED_EVENTS.has(eventName)) return;
  try {
    const config = await getApiConfig(guild.id);
    const webhooks = Array.isArray(config.webhooks) ? config.webhooks : [];
    const tasks = webhooks.filter(webhook =>
      webhook?.enabled === true &&
      Array.isArray(webhook.events) &&
      webhook.events.includes(eventName) &&
      (config.isPremium || FREE_EVENTS.has(eventName))
    ).slice(0, config.isPremium ? 10 : 1);
    await Promise.all(tasks.map(webhook => deliver(webhook, eventName, guild, data)));
  } catch (error) {
    console.error("[API] Error procesando el evento " + eventName + ":", error);
  }
}
