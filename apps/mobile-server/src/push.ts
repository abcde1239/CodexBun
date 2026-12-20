import type { Database } from "bun:sqlite";
import {
  isExpoPushToken,
  isResponseFeed,
  notificationWake,
  type NotificationPushStatus,
  type ResponseFeed,
} from "@codexbun/mobile-protocol/notifications";

type Delivery = "accepted" | "invalid" | "provider-error";
type PushPlatform = "android" | "ios";
type Sender = (token: string, signal: AbortSignal, platform: PushPlatform) => Promise<Delivery>;
const expoEndpoint = "https://exp.host/--/api/v2/push/send";

export function expoWakeSender(endpoint = expoEndpoint, accessToken?: string): Sender {
  const url = new URL(endpoint);
  const loopback = url.protocol === "http:" && url.hostname === "127.0.0.1";
  if (
    (url.protocol !== "https:" && !loopback) ||
    url.username ||
    url.password ||
    url.hash ||
    url.search
  )
    throw Error(
      "Configure a trusted HTTPS Expo-compatible push endpoint or a loopback HTTP receiver.",
    );
  if (loopback && accessToken) throw Error("Push authorization requires HTTPS.");
  return async (token, signal, platform) => {
    try {
      const response = await fetch(url, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
        headers: {
          "Content-Type": "application/json",
          ...(accessToken && { Authorization: `Bearer ${accessToken}` }),
        },
        body: JSON.stringify({
          to: token,
          ttl: 60,
          priority: "high",
          ...(platform === "ios"
            ? {
                title: "CodexBun",
                body: "电脑上的会话有新动态，请打开查看。",
              }
            : { data: { kind: notificationWake } }),
        }),
      });
      if (!response.ok) return "provider-error";
      const { data } = (await response.json()) as {
        data?: { status?: string; id?: string; details?: { error?: string } };
      };
      if (data?.status === "ok" && typeof data.id === "string") return "accepted";
      return data?.details?.error === "DeviceNotRegistered" ? "invalid" : "provider-error";
    } catch {
      return "provider-error";
    }
  };
}

type Registration = {
  device: string;
  token: string;
  platform: PushPlatform;
  instance: string;
  sequence: number;
  startInstance: string;
  startSequence: number;
};

export function notificationPush(
  db: Database,
  binding: () => string | undefined,
  readable: () => string | undefined,
  snapshot: () => Promise<ResponseFeed | undefined>,
  sender?: Sender,
  now = Date.now,
  persistent = () => true,
) {
  const schema = `(
    id INTEGER PRIMARY KEY CHECK(id=1), device TEXT NOT NULL, token TEXT NOT NULL,
    instance TEXT NOT NULL, sequence INTEGER NOT NULL,
    startInstance TEXT NOT NULL, startSequence INTEGER NOT NULL,
    platform TEXT NOT NULL DEFAULT 'android')`;
  db.run("CREATE TABLE IF NOT EXISTS notification_push " + schema);
  db.run("CREATE TEMP TABLE IF NOT EXISTS temp_notification_push " + schema);
  const storage = (table: string) => {
    if (!db.query("SELECT 1 FROM pragma_table_info(?) WHERE name='platform'").get(table))
      db.run(`ALTER TABLE ${table} ADD COLUMN platform TEXT NOT NULL DEFAULT 'android'`);
    return {
      read: db.query<Registration, []>(`SELECT * FROM ${table} WHERE id=1`),
      write: db.query(`INSERT OR REPLACE INTO ${table}
        (id, device, token, instance, sequence, startInstance, startSequence, platform)
        VALUES (1,?,?,?,?,?,?,?)`),
      remove: db.query(`DELETE FROM ${table}`),
    };
  };
  const disk = storage("notification_push");
  const memory = storage("temp_notification_push");
  const save = db.transaction((row: Registration) => {
    const target = persistent() ? disk : memory;
    (target === disk ? memory : disk).remove.run();
    target.write.run(
      row.device,
      row.token,
      row.instance,
      row.sequence,
      row.startInstance,
      row.startSequence,
      row.platform,
    );
  });
  let version = 0;
  let current: AbortController | undefined;
  let status: NotificationPushStatus = "registered";
  let retryAt = 0;
  let delay = 2000;

  function invalidate(drop = false) {
    version++;
    current?.abort();
    if (drop) {
      disk.remove.run();
      memory.remove.run();
    }
    status = "registered";
    retryAt = 0;
    delay = 2000;
  }

  function registration() {
    const row = disk.read.get() ?? memory.read.get();
    if (row && row.device !== binding()) {
      invalidate(true);
      return;
    }
    return row;
  }

  const reply = (code: number, body: object = {}) =>
    Response.json(body, { status: code, headers: { "Cache-Control": "no-store" } });

  return {
    invalidate,
    persist() {
      const row = registration();
      if (row) save(row);
    },
    baseline(this: void, device: string, instance: string) {
      const row = registration();
      if (row?.device !== device) return;
      return row.startInstance === instance ? row.startSequence : 0;
    },
    async http(req: Request, device: string) {
      if (binding() !== device) return reply(403);
      if (req.method === "POST") {
        if (req.headers.get("content-type")?.split(";")[0] !== "application/json")
          return reply(415);
        const body = (await req.json().catch(() => null)) as {
          token?: unknown;
          platform?: unknown;
        } | null;
        if (binding() !== device) return reply(403);
        if (body?.token === null) {
          invalidate(true);
          return reply(200, { status: sender ? "unregistered" : "unconfigured" });
        }
        if (!isExpoPushToken(body?.token)) return reply(400);
        const platform = body.platform ?? "android";
        if (platform !== "android" && platform !== "ios") return reply(400);
        if (readable() !== device) return reply(403);
        if (!sender) return reply(200, { status: "unconfigured" });
        const row = registration();
        if (row?.token !== body.token || row.platform !== platform) {
          const epoch = version;
          const feed = row ? undefined : await snapshot().catch(() => undefined);
          if (epoch !== version || readable() !== device) return reply(409);
          if (!row && !isResponseFeed(feed)) return reply(503);
          invalidate();
          save(
            row
              ? { ...row, token: body.token, platform }
              : {
                  device,
                  token: body.token,
                  platform,
                  instance: feed!.instance,
                  sequence: feed!.latest,
                  startInstance: feed!.instance,
                  startSequence: feed!.latest,
                },
          );
        }
      } else if (req.method !== "GET") return reply(405);
      if (readable() !== device) return reply(403);
      const row = sender && registration();
      return reply(200, {
        status: !sender ? "unconfigured" : row ? status : "unregistered",
        // Capability and delivery ownership are separate from the last provider attempt.
        ...(sender && { iosAlert: row && row.platform === "ios" ? "registered" : "available" }),
      });
    },
    async tick() {
      const row = registration();
      if (!sender || !row || row.device !== readable() || current || retryAt > now()) return;
      const controller = new AbortController();
      current = controller;
      const allowed = () => !controller.signal.aborted && readable() === row.device;
      try {
        const feed = await snapshot();
        if (!allowed() || !isResponseFeed(feed)) return;
        const floor = row.instance === feed.instance ? row.sequence : 0;
        // The desktop already applied notification preferences. Wake for any visible event.
        const fresh = feed.events.some((event) => event.sequence > floor);
        if (fresh) {
          const result = await sender(row.token, controller.signal, row.platform);
          if (!allowed()) return;
          if (result === "invalid") {
            invalidate(true);
            return;
          }
          status = result;
          if (result === "provider-error") {
            retryAt = now() + delay;
            delay = Math.min(delay * 2, 60000);
            return;
          }
          retryAt = 0;
          delay = 2000;
        }
        if (row.instance !== feed.instance || feed.latest > floor)
          save({ ...row, instance: feed.instance, sequence: Math.max(floor, feed.latest) });
      } catch {
        // The host may be offline. Keep the cursor and retry when it returns.
        if (allowed()) retryAt = now() + 5000;
      } finally {
        if (current === controller) current = undefined;
      }
    },
  };
}
