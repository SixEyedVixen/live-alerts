// @name Live Alerts Bridge
// @description Sends new Discord DMs and mentions to Live Alerts (Windhawk) on 127.0.0.1 so they pop on the island
// @version 2.3.0
// @author SixEyedVixen
// @permissions gateway hooks http discord

// Written for the Sunbird (Discord Phoenix) plugin runtime:
//  - gateway events are hook points used with phoenix.hook / phoenix.on
//  - network access is fetch(), allowed by "http" in @permissions above
//  - no WebSocket and no setTimeout/setInterval: phoenix.sleep() is used instead
// Sunbird only exposes message and ready events, so voice/speaking/call
// state cannot be bridged from here; Live Alerts still detects Discord voice
// from Windows audio sessions on its own.

(function () {
    const BRIDGE_PORT = 6469;
    const EVENT_URL = `http://127.0.0.1:${BRIDGE_PORT}/event`;
    const UNREAD_TTL_MS = 30 * 60 * 1000; // forget unread entries after 30 min (no read receipts in Sunbird)

    const phx = typeof phoenix !== "undefined" ? phoenix : globalThis.phoenix;
    if (!phx || !phx.gateway) return;
    const gw = phx.gateway;

    const log = (lvl, msg) => {
        try {
            (phx.log?.[lvl] ?? phx.log?.info)?.call(phx.log, `[LiveAlertsBridge] ${msg}`);
        } catch {
            // ignore
        }
    };

    // Role pings are off everywhere unless the server is listed here
    // (Discord Developer Mode -> right-click a server -> Copy Server ID).
    const settingDefs = {
        roleAlertGuilds: {
            type: "text",
            title: "Role ping servers",
            description: "Server IDs (commas or spaces) where role pings also pop on the island",
            default: "",
        },
        roleAlertRoles: {
            type: "text",
            title: "Only these roles",
            description: "Optional role IDs to limit role pings to; leave blank for any role in those servers",
            default: "",
        },
    };
    let settings;
    try {
        settings = typeof phx.settings?.define === "function" ? phx.settings.define(settingDefs) : null;
    } catch {
        settings = null;
    }
    if (!settings) {
        settings = {};
        for (const k of Object.keys(settingDefs)) settings[k] = settingDefs[k].default;
    }
    const idList = (v) => String(v ?? "").split(/[\s,]+/).filter(Boolean);

    const fetchFn = typeof fetch === "function" ? fetch : typeof phx.fetch === "function" ? phx.fetch.bind(phx) : null;
    if (!fetchFn) {
        log("warn", "fetch is unavailable; check that 'http' is in this plugin's @permissions line");
        return;
    }

    let unloaded = false;
    let selfUserId = "";
    let connected = false;
    let pendingUnread = null; // newest unread payload not yet delivered
    // channelId -> { count, payload, at }
    const unreadByChannel = new Map();

    function setSelf(user) {
        const id = user?.id ?? user?.user?.id;
        if (id) selfUserId = String(id);
    }

    async function resolveSelf() {
        if (selfUserId) return selfUserId;
        try {
            setSelf(await phx.discord?.me?.());
        } catch {
            // ignore
        }
        return selfUserId;
    }

    async function post(payload) {
        try {
            const res = await fetchFn(EVENT_URL, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload),
            });
            const ok = !res || res.ok !== false;
            if (ok && !connected) log("info", "Connected to Live Alerts on 127.0.0.1:" + BRIDGE_PORT);
            connected = ok;
            return ok;
        } catch (err) {
            if (connected) log("warn", "Live Alerts not reachable: " + String(err));
            connected = false;
            return false;
        }
    }

    async function sendUnread(payload) {
        if (unloaded) return;
        if (!(await post(payload))) pendingUnread = payload;
        else if (pendingUnread === payload) pendingUnread = null;
    }

    function totalUnread() {
        const now = Date.now();
        let total = 0;
        for (const [key, v] of unreadByChannel) {
            if (now - v.at > UNREAD_TTL_MS) unreadByChannel.delete(key);
            else total += v.count;
        }
        return total;
    }

    function channelMeta(msg) {
        // Message objects may carry names directly; fall back to ids.
        const ch = msg.channel ?? {};
        const guild = msg.guild ?? {};
        return {
            channelName: String(ch.name ?? msg.channel_name ?? msg.channelName ?? ""),
            guildName: String(guild.name ?? msg.guild_name ?? msg.guildName ?? ""),
        };
    }

    // Turn Discord's raw markup (<@id>, <@&id>, <#id>, <:emoji:id>, <t:unix>)
    // into readable text for the island preview.
    function readableContent(msg) {
        const names = new Map();
        for (const m of Array.isArray(msg.mentions) ? msg.mentions : []) {
            if (!m || typeof m !== "object" || !m.id) continue;
            const name = m.member?.nick ?? m.global_name ?? m.globalName ?? m.username;
            if (name) names.set(String(m.id), String(name));
        }
        return String(msg.content ?? "")
            .replace(/<@!?(\d+)>/g, (_, id) => "@" + (names.get(id) ?? "user"))
            .replace(/<@&\d+>/g, "@role")
            .replace(/<#\d+>/g, "#channel")
            .replace(/<a?:(\w+):\d+>/g, ":$1:")
            .replace(/<\/([\w-]+(?: [\w-]+)*):\d+>/g, "/$1")
            .replace(/<t:(\d+)(?::\w)?>/g, (_, s) => {
                try {
                    return new Date(Number(s) * 1000).toLocaleString();
                } catch {
                    return "";
                }
            })
            .replace(/[ \t]+\n/g, "\n")
            .replace(/\n{3,}/g, "\n\n")
            .trim();
    }

    function isWatchedRolePing(msg) {
        const roles = (msg.mention_roles ?? msg.mentionRoles ?? []).map((r) => String(r?.id ?? r));
        if (!roles.length) return false;
        const guildId = String(msg.guild_id ?? msg.guildId ?? "");
        if (!guildId || !idList(settings.roleAlertGuilds).includes(guildId)) return false;
        const only = idList(settings.roleAlertRoles);
        return !only.length || roles.some((r) => only.includes(r));
    }

    // First attachment, as flat fields for the island. For images and videos it
    // sends Discord's media-proxy URL resized to about 160x120, so only a small
    // thumbnail is ever downloaded (never the original). Spoilers get no URL.
    function attachmentFields(msg) {
        const a = Array.isArray(msg.attachments) ? msg.attachments[0] : null;
        if (!a || typeof a !== "object") return {};
        const name = String(a.filename ?? a.name ?? "file");
        const type = String(a.content_type ?? a.contentType ?? "").toLowerCase();
        const spoiler = /^SPOILER_/i.test(name) || ((Number(a.flags) || 0) & 8) !== 0;
        const kind = type.startsWith("image/") ? "image" : type.startsWith("video/") ? "video" : "file";
        const out = {
            attachKind: kind,
            attachName: name.slice(0, 80),
            attachSize: Number(a.size) || 0,
            attachSpoiler: spoiler,
        };
        const base = String(a.proxy_url ?? a.proxyUrl ?? "");
        if (!spoiler && kind !== "file" && base.startsWith("https://media.discordapp.net/")) {
            const w = Number(a.width) || 0;
            const h = Number(a.height) || 0;
            let tw = 160;
            let th = 120;
            if (w > 0 && h > 0) {
                const s = Math.min(160 / w, 120 / h, 1);
                tw = Math.max(1, Math.round(w * s));
                th = Math.max(1, Math.round(h * s));
            }
            const sep = base.includes("?") ? (/[?&]$/.test(base) ? "" : "&") : "?";
            let params = `width=${tw}&height=${th}`;
            // Video: still frame. GIF/WebP: a PNG the island can always decode.
            if (kind === "video") params += "&format=jpeg";
            else if (type === "image/gif" || type === "image/webp") params += "&format=png";
            out.attachUrl = base + sep + params;
        }
        return out;
    }

    async function onMessage(raw) {
        const msg = raw?.message ?? raw;
        if (!msg || unloaded) return;
        const myId = await resolveSelf();
        const authorId = String(msg.author?.id ?? "");
        const chanId = String(msg.channel_id ?? msg.channelId ?? "");

        // You sent something in this channel: treat it as read.
        if (myId && authorId === myId) {
            if (chanId && unreadByChannel.delete(chanId)) {
                const total = totalUnread();
                await sendUnread({ type: "unread", count: total, isNew: false, lastAuthor: "", lastChannel: "", guildName: "", preview: "" });
            }
            return;
        }

        const isDm = !msg.guild_id && !msg.guildId;
        const mentionsMe =
            Boolean(myId && Array.isArray(msg.mentions) && msg.mentions.some((m) => String(m?.id ?? m) === myId)) ||
            Boolean(msg.mention_everyone ?? msg.mentionEveryone);
        if (!isDm && !mentionsMe && !isWatchedRolePing(msg)) return;

        const author = String(
            msg.member?.nick ?? msg.author?.global_name ?? msg.author?.globalName ?? msg.author?.username ?? "Discord"
        );
        const attach = attachmentFields(msg);
        const content =
            readableContent(msg) ||
            (attach.attachKind
                ? (attach.attachSpoiler ? "Spoiler attachment" : attach.attachName)
                : msg.embeds?.length ? "[Embed]" : msg.sticker_items?.length ? "[Sticker]" : "New message");
        const meta = channelMeta(msg);

        const key = chanId || "_";
        const prev = unreadByChannel.get(key);
        const payload = {
            type: "unread",
            count: 0,
            isNew: true,
            lastAuthor: author,
            lastChannel: isDm ? "" : meta.channelName,
            guildName: isDm ? "" : meta.guildName,
            channelId: chanId,
            isDm,
            preview: content.length > 320 ? content.slice(0, 320) + "..." : content,
            ...attach,
        };
        unreadByChannel.set(key, { count: (prev?.count ?? 0) + 1, payload, at: Date.now() });
        payload.count = totalUnread();
        await sendUnread(payload);
    }

    // after(): runs once the client has the message, never blocks or changes it.
    try {
        if (typeof phx.hook === "function") {
            phx.hook(gw.messageCreate, {
                after(message) {
                    onMessage(message);
                },
            });
        } else {
            phx.on(gw.messageCreate, (message) => {
                onMessage(message);
            });
        }
    } catch (err) {
        log("warn", "Could not hook messageCreate: " + String(err));
        return;
    }

    try {
        phx.on?.(gw.ready, (ev) => setSelf(ev?.user ?? ev));
    } catch {
        // optional
    }

    if (typeof phx.onUnload === "function") {
        phx.onUnload(() => {
            unloaded = true;
        });
    }

    // Keep-alive loop: says hello so Live Alerts shows the bridge as connected,
    // re-sends a message that was missed while Live Alerts was asleep, and
    // expires stale unread entries. One small localhost POST every 15s.
    (async () => {
        await resolveSelf();
        let lastTotal = -1;
        while (!unloaded) {
            if (pendingUnread) {
                await sendUnread(pendingUnread);
            } else {
                const total = totalUnread();
                if (total !== lastTotal && lastTotal !== -1) {
                    await post({ type: "unread", count: total, isNew: false, lastAuthor: "", lastChannel: "", guildName: "", preview: "" });
                } else {
                    await post({ type: "hello", client: "phoenix-sunbird", version: "2.3.0" });
                }
                lastTotal = total;
            }
            if (typeof phx.sleep !== "function") break;
            await phx.sleep(connected ? 15000 : 5000);
        }
    })();

    log("info", "Live Alerts bridge loaded (DMs and mentions -> 127.0.0.1:" + BRIDGE_PORT + ")");
})();
