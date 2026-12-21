const encoder = new TextEncoder();

export function randomSecret() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export function bytesToBase64(bytes: Uint8Array) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(binary);
}

type Secrets = { token: string; webhookSecret: string };

export function instanceSecrets(instanceId: string) {
  const key =
    Deno.env.get("EC8A_WHATSAPP_ENCRYPTION_KEY") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!key || key.length < 32) throw new Error("EC8A credentials unavailable");
  return credentialStore(key, instanceId);
}

export function credentialStore(installationKey: string, instanceId: string) {
  const context = encoder.encode(`Eagle Eye EC8A WhatsApp v1:${instanceId}`);
  const key = crypto.subtle
    .importKey("raw", encoder.encode(installationKey), "HKDF", false, ["deriveKey"])
    .then((material) =>
      crypto.subtle.deriveKey(
        {
          name: "HKDF",
          hash: "SHA-256",
          salt: context,
          info: encoder.encode("instance credentials"),
        },
        material,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
      ),
    );

  return {
    async seal(secrets: Secrets) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const cipher = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: context },
        await key,
        encoder.encode(JSON.stringify(secrets)),
      );
      return `${bytesToBase64(iv)}.${bytesToBase64(new Uint8Array(cipher))}`;
    },
    async open(ciphertext: string): Promise<Secrets> {
      const [iv, cipher] = ciphertext
        .split(".")
        .map((part) => Uint8Array.from(atob(part), (char) => char.charCodeAt(0)));
      const plaintext = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv, additionalData: context },
        await key,
        cipher,
      );
      return JSON.parse(new TextDecoder().decode(plaintext));
    },
  };
}
