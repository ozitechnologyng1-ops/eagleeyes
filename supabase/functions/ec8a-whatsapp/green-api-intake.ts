import { greenMediaUrl } from "./green-api-client.ts";

const personalChatId = /^\d{6,20}@(c\.us|lid)$/;
const messageIdPattern = /^[A-Za-z0-9_-]{1,160}$/;
const instanceIdPattern = /^\d{1,20}$/;
const scanImageTypes = new Set(["image/jpeg", "image/png", "image/webp"]);

type Envelope = {
  instanceId: string;
  messageId: string;
  chatId: string;
  senderId: string;
  providerTimestamp?: number;
};

export type IncomingMessage = Envelope &
  (
    | { kind: "photo"; mimeType: string; mediaUrl?: string }
    | { kind: "text"; text: string; quotedMessageId: string | null; privateTextRemoved?: boolean }
    | { kind: "audio" | "video" | "document" | "location" | "other" }
  );

export type AgentAction =
  | { kind: "scan_ec8a"; mimeType: string }
  | { kind: "confirm_result"; reference: string }
  | { kind: "request_replacement"; reference: string }
  | { kind: "correct_votes"; reference?: string; party: string; votes: number; previous?: number }
  | { kind: "reply"; message: string };

function object(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
}

function identifier(value: unknown): string | null {
  if (typeof value === "string" && messageIdPattern.test(value)) return value;
  return null;
}

export function readIncomingMessage(payload: unknown): IncomingMessage | null {
  const event = object(payload);
  if (event?.typeWebhook !== "incomingMessageReceived") return null;

  const rawInstance = object(event.instanceData)?.idInstance;
  const instanceId =
    typeof rawInstance === "number" && Number.isSafeInteger(rawInstance)
      ? String(rawInstance)
      : rawInstance;
  const messageId = identifier(event.idMessage);
  const sender = object(event.senderData);
  const chatId = sender?.chatId;
  const senderId = sender?.sender;
  const data = object(event.messageData);
  if (
    typeof instanceId !== "string" ||
    !instanceIdPattern.test(instanceId) ||
    !messageId ||
    typeof chatId !== "string" ||
    !personalChatId.test(chatId) ||
    typeof senderId !== "string" ||
    !personalChatId.test(senderId) ||
    !data ||
    sender?.fromMe === true ||
    object(event.instanceData)?.wid === senderId
  )
    return null;

  const timestamp = event.timestamp;
  const envelope = {
    instanceId,
    messageId,
    chatId,
    senderId,
    ...(typeof timestamp === "number" && Number.isSafeInteger(timestamp) && timestamp > 0
      ? { providerTimestamp: timestamp }
      : {}),
  };
  const file = object(data.fileMessageData);
  const mimeType = typeof file?.mimeType === "string" ? file.mimeType.toLowerCase() : "";
  switch (data.typeMessage) {
    case "imageMessage":
    case "documentMessage":
      if (scanImageTypes.has(mimeType)) {
        const link = greenMediaUrl(file?.downloadUrl, instanceId);
        return { ...envelope, kind: "photo", mimeType, ...(link ? { mediaUrl: link.href } : {}) };
      }
      return { ...envelope, kind: "document" };
    case "textMessage":
    case "extendedTextMessage": {
      const text =
        data.typeMessage === "textMessage"
          ? object(data.textMessageData)?.textMessage
          : object(data.extendedTextMessageData)?.text;
      if (typeof text !== "string") return null;
      return {
        ...envelope,
        kind: "text",
        text: text.trim().slice(0, 1024),
        quotedMessageId: identifier(object(data.quotedMessage)?.stanzaId),
      };
    }
    case "audioMessage":
      return { ...envelope, kind: "audio" };
    case "videoMessage":
      return { ...envelope, kind: "video" };
    case "locationMessage":
      return { ...envelope, kind: "location" };
    default:
      return { ...envelope, kind: "other" };
  }
}

export function routeAgentAction(message: IncomingMessage): AgentAction {
  if (message.kind === "photo") return { kind: "scan_ec8a", mimeType: message.mimeType };
  if (message.kind === "text") {
    const command = /^(CONFIRM|RETAKE)\s+(R-[A-Z0-9]{6,20})$/i.exec(message.text);
    if (command) {
      return {
        kind: command[1].toUpperCase() === "CONFIRM" ? "confirm_result" : "request_replacement",
        reference: command[2].toUpperCase(),
      };
    }
    const correction =
      /^(?:(R-[A-F0-9]{16})\s+)?(?:(?:change|correct|set)\s+)?([A-Z]{1,12})(?:\s+from\s+(\d{1,9})\s+to\s+|\s+(?:should\s+be\s+|is\s+|to\s+)?|\s*[:=]\s*)(\d{1,9})\s*(?:votes?)?[.!]?$/i.exec(
        message.text,
      );
    if (correction) {
      return {
        kind: "correct_votes",
        reference: correction[1]?.toUpperCase(),
        party: correction[2].toUpperCase(),
        votes: Number(correction[4]),
        previous: correction[3] === undefined ? undefined : Number(correction[3]),
      };
    }
  }
  return {
    kind: "reply",
    message:
      message.kind === "audio" || message.kind === "video"
        ? "Please send a clear photo of the election sheet so I can read the figures."
        : message.kind === "location"
          ? "For result collection, send a clear photo of the election sheet."
          : "Send a clear photo of the election sheet, or tell me which party’s vote count needs correcting.",
  };
}

const bodyLimit = 256_000;

async function readPayload(request: Request): Promise<unknown> {
  if (!request.body) throw new SyntaxError("Missing body");
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let length = 0;
  let body = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return JSON.parse(body + decoder.decode());
      length += value.byteLength;
      if (length > bodyLimit) {
        await reader.cancel();
        throw new RangeError("Webhook body is too large");
      }
      body += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

async function verifyBearer(header: string | null, secret: string): Promise<boolean> {
  if (!header?.startsWith("Bearer ") || header.length <= 7 || header.length > 512) return false;
  const encoder = new TextEncoder();
  const algorithm = { name: "HMAC", hash: "SHA-256" };
  const [provided, expected] = await Promise.all(
    [header.slice(7), secret].map((token) =>
      crypto.subtle.importKey("raw", encoder.encode(token), algorithm, false, ["sign", "verify"]),
    ),
  );
  const data = encoder.encode("Eagle Eye GREEN-API webhook");
  const signature = await crypto.subtle.sign("HMAC", provided, data);
  return crypto.subtle.verify("HMAC", expected, signature, data);
}

export function createGreenApiIntake(config: {
  instanceId: string;
  webhookSecret: string;
  enqueue: (message: IncomingMessage) => Promise<void>;
  forward?: (payload: unknown) => Promise<Response>;
}) {
  if (!instanceIdPattern.test(config.instanceId) || config.webhookSecret.length < 32) {
    throw new Error("A valid GREEN-API instance ID and webhook secret are required");
  }

  return async (request: Request) => {
    if (request.method !== "POST") return new Response(null, { status: 405 });
    if (!(await verifyBearer(request.headers.get("Authorization"), config.webhookSecret))) {
      return new Response(null, { status: 401 });
    }

    let payload: unknown;
    try {
      payload = await readPayload(request);
    } catch (error) {
      return new Response(null, { status: error instanceof RangeError ? 413 : 400 });
    }

    if (
      config.forward &&
      String(object(object(payload)?.instanceData)?.idInstance) !== config.instanceId
    ) {
      return new Response(null, { status: 403 });
    }
    const message = readIncomingMessage(payload);
    if (config.forward && !message) return config.forward(payload);
    if (!message) return new Response(null, { status: 200 });
    if (message.instanceId !== config.instanceId) return new Response(null, { status: 403 });
    try {
      await config.enqueue(message);
    } catch {
      return new Response(null, { status: 503 });
    }
    return new Response(null, { status: 200 });
  };
}
