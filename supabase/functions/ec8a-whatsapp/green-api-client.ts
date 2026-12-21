import type { IncomingMessage } from "./green-api-intake.ts";

type Credentials = { apiUrl: string; instanceId: string; token: string };
type Photo = Extract<IncomingMessage, { kind: "photo" }>;

const serviceDomains = ["green-api.com", "greenapi.com", "greenapi.net"];
const fileDomains = ["sw-media.storage.yandexcloud.net"];
const imageLimit = 3_000_000;

class GreenApiHttpError extends Error {
  constructor(
    method: string,
    readonly status: number,
  ) {
    super(`GREEN-API ${method} failed (${status})`);
  }
}

export class PhotoDownloadError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function downloadErrorCode(error: unknown) {
  if (error instanceof PhotoDownloadError) return error.code;
  if (error instanceof GreenApiHttpError) return `provider-${error.status}`;
  return "network";
}

function isServiceHost(hostname: string) {
  return serviceDomains.some((domain) => hostname === domain || hostname.endsWith("." + domain));
}

function secureUrl(value: string) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.port) {
    throw new Error("Invalid GREEN-API URL");
  }
  return url;
}

export function greenMediaUrl(value: unknown, instanceId: string): URL | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = secureUrl(value);
    if (isServiceHost(url.hostname) || fileDomains.includes(url.hostname)) return url;
    if (!/^\d{6,20}$/.test(instanceId)) return null;

    if (
      instanceId.startsWith("7700") &&
      url.hostname === "do-media-7700.fra1.digitaloceanspaces.com"
    )
      return url;

    // GREEN-API also uses cluster-specific media buckets on its shared storage provider.
    const bucket = `sw-media-${instanceId.slice(0, 4)}`;
    const folder = `/${instanceId}/`;
    if (url.hostname === `${bucket}.storage.yandexcloud.net` && url.pathname.startsWith(folder))
      return url;
    if (
      url.hostname === "storage.yandexcloud.net" &&
      (url.pathname.startsWith(`/${bucket}${folder}`) ||
        url.pathname.startsWith(`/sw-media${folder}`))
    )
      return url;
    return null;
  } catch {
    return null;
  }
}

function unsafeMediaError(value: string) {
  let reason = "invalid-url";
  try {
    const url = new URL(value);
    const scheme =
      url.protocol === "https:" ? "https" : url.protocol === "http:" ? "http" : "scheme";
    const host = /^[a-z0-9.-]{1,95}$/i.test(url.hostname) ? url.hostname : "invalid-host";
    reason = `${scheme}-${host}${url.port ? `-${url.port}` : ""}`;
  } catch {
    // Never echo the URL, which can contain provider credentials or a signed object path.
  }
  return new PhotoDownloadError(`unsafe-link:${reason}`, "Unexpected GREEN-API file host");
}

function matchesImageType(data: Uint8Array, mimeType: string) {
  switch (mimeType) {
    case "image/jpeg":
      return data[0] === 255 && data[1] === 216 && data[2] === 255;
    case "image/png":
      return [137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => data[i] === byte);
    case "image/webp":
      return (
        String.fromCharCode(...data.subarray(0, 4)) === "RIFF" &&
        String.fromCharCode(...data.subarray(8, 12)) === "WEBP"
      );
    default:
      return false;
  }
}

async function boundedImage(response: Response, mimeType: string) {
  if (!response.ok || !response.body) {
    throw new PhotoDownloadError(`file-${response.status}`, "GREEN-API photo is unavailable");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > imageLimit) {
        await reader.cancel();
        throw new PhotoDownloadError("too-large", "Photo exceeds the EC8A scanner limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const data = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.byteLength;
  }
  if (!matchesImageType(data, mimeType))
    throw new PhotoDownloadError("invalid-image", "Invalid EC8A photo");
  return data;
}

export function createGreenApiClient(credentials: Credentials, request = fetch) {
  const base = secureUrl(credentials.apiUrl);
  if (
    !isServiceHost(base.hostname) ||
    base.pathname !== "/" ||
    base.search ||
    base.hash ||
    !/^\d{1,20}$/.test(credentials.instanceId) ||
    !/^[A-Za-z0-9_-]{20,200}$/.test(credentials.token)
  )
    throw new Error("Invalid GREEN-API instance settings");

  async function call(
    method:
      | "downloadFile"
      | "sendMessage"
      | "getMessage"
      | "getStateInstance"
      | "getSettings"
      | "setSettings",
    body?: Record<string, string>,
    deadline?: AbortSignal,
  ) {
    const url = new URL(
      "/waInstance" + credentials.instanceId + "/" + method + "/" + credentials.token,
      base,
    );
    const response = await request(url, {
      method: body ? "POST" : "GET",
      headers: body
        ? { "Content-Type": "application/json", Accept: "application/json" }
        : { Accept: "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
      signal: deadline
        ? AbortSignal.any([deadline, AbortSignal.timeout(10_000)])
        : AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new GreenApiHttpError(method, response.status);
    return await response.json();
  }

  async function fetchPhoto(downloadUrl: unknown, mimeType: string, deadline: AbortSignal) {
    if (typeof downloadUrl !== "string")
      throw new PhotoDownloadError("no-link", "GREEN-API returned no photo URL");
    let next: string = downloadUrl;
    const signal = AbortSignal.any([deadline, AbortSignal.timeout(12_000)]);
    for (let redirects = 0; redirects <= 2; redirects++) {
      const url = greenMediaUrl(next, credentials.instanceId);
      if (!url) {
        throw unsafeMediaError(next);
      }
      const image = await request(url, { redirect: "manual", signal });
      if (![301, 302, 303, 307, 308].includes(image.status)) return boundedImage(image, mimeType);
      await image.body?.cancel();
      const location = image.headers.get("location");
      if (!location) break;
      try {
        next = new URL(location, url).href;
      } catch {
        throw unsafeMediaError(location);
      }
    }
    throw new PhotoDownloadError("redirect", "Could not follow the GREEN-API photo link");
  }

  function validateMessage(message: IncomingMessage) {
    if (
      message.instanceId !== credentials.instanceId ||
      !/^\d{6,20}@(c\.us|lid)$/.test(message.chatId) ||
      !/^[A-Za-z0-9_-]{1,160}$/.test(message.messageId)
    )
      throw new Error("Message does not belong to this GREEN-API instance");
  }

  return {
    async connection() {
      const state = await call("getStateInstance");
      if (state.stateInstance !== "authorized") return null;
      const settings = await call("getSettings");
      if (typeof settings.webhookUrl !== "string" || !/^\d{6,20}@c\.us$/.test(settings.wid)) {
        throw new Error("GREEN-API settings are incomplete");
      }
      return {
        webhookUrl: settings.webhookUrl,
        incomingEnabled: settings.incomingWebhook === "yes",
        outgoingStatusEnabled: settings.outgoingWebhook === "yes",
        phone: (settings.wid as string).split("@")[0],
      };
    },
    async configure(webhookUrl: string, webhookUrlToken: string) {
      const response = await call("setSettings", {
        webhookUrl,
        webhookUrlToken: `Bearer ${webhookUrlToken}`,
        incomingWebhook: "yes",
        outgoingWebhook: "yes",
      });
      if (response.saveSettings !== true) throw new Error("GREEN-API did not save the webhook");
    },
    async downloadPhoto(message: Photo) {
      validateMessage(message);
      const receipt = { chatId: message.chatId, idMessage: message.messageId };
      const deadline = AbortSignal.timeout(35_000);
      if (message.mediaUrl) {
        try {
          return await fetchPhoto(message.mediaUrl, message.mimeType, deadline);
        } catch (error) {
          if (error instanceof PhotoDownloadError && error.code === "too-large") throw error;
        }
      }
      try {
        const response = await call("downloadFile", receipt, deadline);
        return await fetchPhoto(response.downloadUrl, message.mimeType, deadline);
      } catch (error) {
        if (error instanceof PhotoDownloadError && error.code === "too-large") throw error;
        let alternate;
        try {
          alternate = await call("getMessage", receipt, deadline);
          if (
            alternate.type !== "incoming" ||
            alternate.idMessage !== receipt.idMessage ||
            alternate.chatId !== receipt.chatId ||
            !["imageMessage", "documentMessage"].includes(alternate.typeMessage)
          ) {
            throw new PhotoDownloadError(
              "journal-mismatch",
              "GREEN-API returned an unverified photo record",
            );
          }
          return await fetchPhoto(alternate.downloadUrl, message.mimeType, deadline);
        } catch (journalError) {
          if (journalError instanceof PhotoDownloadError && journalError.code === "too-large")
            throw journalError;
          throw new PhotoDownloadError(
            `${downloadErrorCode(error)}/${downloadErrorCode(journalError)}`,
            error instanceof Error ? error.message : "GREEN-API photo is unavailable",
          );
        }
      }
    },
    async reply(message: IncomingMessage, text: string) {
      validateMessage(message);
      if (!text.trim() || text.length > 20_000) throw new Error("Invalid WhatsApp reply");
      const response = await call("sendMessage", { chatId: message.chatId, message: text });
      if (typeof response.idMessage !== "string") throw new Error("GREEN-API returned no reply ID");
      return response.idMessage as string;
    },
    async replyStatus(chatId: string, idMessage: string) {
      if (!/^\d{6,20}@(c\.us|lid)$/.test(chatId) || !/^[A-Za-z0-9_-]{1,160}$/.test(idMessage))
        return null;
      const response = await call("getMessage", { chatId, idMessage });
      if (response.type !== "outgoing" || response.idMessage !== idMessage) return null;
      const status = response.statusMessage;
      return ["pending", "sent", "delivered", "read", "failed", "yellowCard"].includes(status)
        ? (status as string)
        : null;
    },
  };
}
