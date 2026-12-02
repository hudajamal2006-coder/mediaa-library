import { neon } from "@neondatabase/serverless";

const SESSION_DAYS = 30;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const encoder = new TextEncoder();

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

function getDb(env) {
  if (!env.DATABASE_URL) {
    throw new HttpError(503, "Pangkalan data belum dikonfigurasi.");
  }
  return neon(env.DATABASE_URL);
}

function bytesToBase64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value) {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return bytesToBase64(new Uint8Array(digest));
}

async function hashPassword(password, salt = crypto.getRandomValues(new Uint8Array(16)), iterations = 100000) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    key,
    256,
  );
  return `pbkdf2$${iterations}$${bytesToBase64(salt)}$${bytesToBase64(new Uint8Array(bits))}`;
}

async function verifyPassword(password, storedHash) {
  const [algorithm, iterationText, saltText, expectedText] = storedHash.split("$");
  if (algorithm !== "pbkdf2" || !iterationText || !saltText || !expectedText) return false;
  const actual = await hashPassword(password, base64ToBytes(saltText), Number(iterationText));
  return actual === `pbkdf2$${iterationText}$${saltText}$${expectedText}`;
}

function cookieValue(request, name) {
  const cookie = request.headers.get("cookie") || "";
  const entry = cookie.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
  return entry ? entry.slice(name.length + 1) : null;
}

function sessionCookie(token, env, clear = false) {
  const secure = env.APP_ENV === "development" ? "" : "; Secure";
  const maxAge = clear ? 0 : SESSION_DAYS * 24 * 60 * 60;
  return `rb_session=${clear ? "" : token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

async function getViewer(request, env, sql) {
  const token = cookieValue(request, "rb_session");
  if (!token) return null;
  const tokenHash = await sha256(token);
  const rows = await sql`
    SELECT u.id, u.username, u.email, u.role
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ${tokenHash} AND s.expires_at > NOW()
    LIMIT 1
  `;
  return rows[0] || null;
}

async function createSession(user, env, sql) {
  const token = bytesToBase64(crypto.getRandomValues(new Uint8Array(32)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
  const tokenHash = await sha256(token);
  await sql`
    INSERT INTO sessions (token_hash, user_id, expires_at)
    VALUES (${tokenHash}, ${user.id}, NOW() + (${SESSION_DAYS} * INTERVAL '1 day'))
  `;
  return json({ user }, 200, { "set-cookie": sessionCookie(token, env) });
}

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    throw new HttpError(400, "Format permintaan tidak sah.");
  }
}

function requireUser(viewer) {
  if (!viewer) throw new HttpError(401, "Sila log masuk untuk meneruskan.");
  return viewer;
}

function isAdmin(viewer) {
  return viewer?.role === "admin";
}

function validateMediaSignature(kind, mimeType, bytes) {
  const startsWith = (...values) => values.every((value, index) => bytes[index] === value);
  const textAt = (offset, text) => new TextDecoder().decode(bytes.slice(offset, offset + text.length)) === text;
  if (kind === "pdf") return mimeType === "application/pdf" && textAt(0, "%PDF-");
  if (kind === "image") {
    return (
      (mimeType === "image/jpeg" && startsWith(0xff, 0xd8, 0xff)) ||
      (mimeType === "image/png" && startsWith(0x89, 0x50, 0x4e, 0x47)) ||
      (mimeType === "image/gif" && (textAt(0, "GIF87a") || textAt(0, "GIF89a"))) ||
      (mimeType === "image/webp" && textAt(0, "RIFF") && textAt(8, "WEBP"))
    );
  }
  if (kind === "audio") {
    return (
      (mimeType === "audio/mpeg" && (textAt(0, "ID3") || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0))) ||
      (mimeType === "audio/wav" && textAt(0, "RIFF") && textAt(8, "WAVE")) ||
      (mimeType === "audio/ogg" && textAt(0, "OggS")) ||
      (mimeType === "audio/webm" && startsWith(0x1a, 0x45, 0xdf, 0xa3)) ||
      (mimeType === "audio/mp4" && textAt(4, "ftyp"))
    );
  }
  return false;
}

function mediaKind(mimeType) {
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("audio/")) return "audio";
  if (mimeType === "application/pdf") return "pdf";
  return null;
}

function safeInlineFilename(title, extension) {
  const clean = title.normalize("NFKD").replace(/[^\w.-]+/g, "_").slice(0, 80) || "media";
  return `${clean}.${extension}`;
}

async function serveMediaFile(request, env, sql, mediaId) {
  const rows = await sql`SELECT object_key, mime_type, title, kind FROM media WHERE id = ${mediaId} LIMIT 1`;
  const media = rows[0];
  if (!media) throw new HttpError(404, "Kandungan tidak ditemui.");
  if (!env.MEDIA_BUCKET) throw new HttpError(503, "Storan R2 belum dikonfigurasi.");

  const rangeHeader = request.headers.get("range");
  let object;
  let status = 200;
  const headers = new Headers({
    "accept-ranges": "bytes",
    "content-type": media.mime_type,
    "content-disposition": `inline; filename="${safeInlineFilename(media.title, media.kind === "image" ? "image" : media.kind === "audio" ? "audio" : "pdf")}"`,
    "cache-control": "public, max-age=3600",
    "x-content-type-options": "nosniff",
  });

  if (rangeHeader) {
    const range = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
    if (!range) throw new HttpError(416, "Julat byte tidak sah.");
    const start = range[1] ? Number(range[1]) : null;
    const end = range[2] ? Number(range[2]) : null;
    const head = await env.MEDIA_BUCKET.head(media.object_key);
    if (!head) throw new HttpError(404, "Fail tidak ditemui dalam storan.");
    const size = head.size;
    let offset;
    let length;
    if (start === null && end !== null) {
      length = Math.min(end, size);
      offset = size - length;
    } else {
      offset = start ?? 0;
      length = Math.min((end ?? (size - 1)) - offset + 1, size - offset);
    }
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length <= 0 || offset >= size) {
      return new Response(null, {
        status: 416,
        headers: { "content-range": `bytes */${size}`, "accept-ranges": "bytes" },
      });
    }
    object = await env.MEDIA_BUCKET.get(media.object_key, { range: { offset, length } });
    status = 206;
    headers.set("content-range", `bytes ${offset}-${offset + length - 1}/${size}`);
    headers.set("content-length", String(length));
  } else {
    object = await env.MEDIA_BUCKET.get(media.object_key);
    if (object) headers.set("content-length", String(object.size));
  }
  if (!object) throw new HttpError(404, "Fail tidak ditemui dalam storan.");
  return new Response(object.body, { status, headers });
}

async function handleApi(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const sql = getDb(env);

  if (path === "/api/register" && method === "POST") {
    const body = await readJson(request);
    const username = String(body.username || "").trim();
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");
    const setupKey = String(body.setupKey || "");
    if (!/^[\p{L}\p{N}_. -]{2,32}$/u.test(username)) {
      throw new HttpError(400, "Nama pengguna mesti 2 hingga 32 aksara.");
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      throw new HttpError(400, "Alamat e-mel tidak sah.");
    }
    if (password.length < 10 || password.length > 128) {
      throw new HttpError(400, "Kata laluan mesti sekurang-kurangnya 10 aksara.");
    }
    const isAdminEmail = Boolean(env.ADMIN_EMAIL && email === env.ADMIN_EMAIL.trim().toLowerCase());
    if (isAdminEmail && (!env.ADMIN_SETUP_KEY || setupKey !== env.ADMIN_SETUP_KEY)) {
      throw new HttpError(403, "Kunci pendaftaran superadmin tidak sah.");
    }
    const existing = await sql`
      SELECT id FROM users
      WHERE LOWER(email) = ${email} OR LOWER(username) = ${username.toLowerCase()}
      LIMIT 1
    `;
    if (existing.length) throw new HttpError(409, "E-mel atau nama pengguna sudah digunakan.");
    const passwordHash = await hashPassword(password);
    const rows = await sql`
      INSERT INTO users (username, email, password_hash, role)
      VALUES (${username}, ${email}, ${passwordHash}, ${isAdminEmail ? "admin" : "user"})
      RETURNING id, username, email, role
    `;
    return createSession(rows[0], env, sql);
  }

  if (path === "/api/login" && method === "POST") {
    const body = await readJson(request);
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");
    if (!email || !password) throw new HttpError(400, "Isi e-mel dan kata laluan.");
    const rows = await sql`
      SELECT id, username, email, role, password_hash
      FROM users WHERE LOWER(email) = ${email} LIMIT 1
    `;
    if (!rows[0] || !(await verifyPassword(password, rows[0].password_hash))) {
      throw new HttpError(401, "E-mel atau kata laluan tidak betul.");
    }
    const { password_hash: _passwordHash, ...user } = rows[0];
    return createSession(user, env, sql);
  }

  if (path === "/api/logout" && method === "POST") {
    const token = cookieValue(request, "rb_session");
    if (token) await sql`DELETE FROM sessions WHERE token_hash = ${await sha256(token)}`;
    return json({ ok: true }, 200, { "set-cookie": sessionCookie("", env, true) });
  }

  if (path === "/api/me" && method === "GET") {
    return json({ user: await getViewer(request, env, sql) });
  }

  if (path === "/api/media" && method === "GET") {
    const viewer = await getViewer(request, env, sql);
    const selectedKind = url.searchParams.get("kind");
    const kind = selectedKind && selectedKind !== "all" ? selectedKind : null;
    if (kind && !["image", "audio", "pdf"].includes(kind)) {
      throw new HttpError(400, "Kategori tidak sah.");
    }
    const rows = await sql`
      SELECT m.id, m.title, m.description, m.kind, m.mime_type, m.size_bytes, m.created_at,
        u.id AS owner_id, u.username AS owner_username,
        (SELECT COUNT(*)::int FROM likes l WHERE l.media_id = m.id) AS likes_count,
        (SELECT COUNT(*)::int FROM comments c WHERE c.media_id = m.id) AS comments_count,
        EXISTS(SELECT 1 FROM likes l WHERE l.media_id = m.id AND l.user_id = ${viewer?.id ?? null}) AS liked
      FROM media m
      JOIN users u ON u.id = m.owner_id
      WHERE (${kind === null} OR m.kind = ${kind})
      ORDER BY m.created_at DESC
      LIMIT 100
    `;
    return json({ media: rows });
  }

  const mediaMatch = /^\/api\/media\/([0-9a-f-]+)(?:\/(file|like|comments))?$/.exec(path);
  if (mediaMatch) {
    const [, mediaId, action] = mediaMatch;
    if (action === "file" && method === "GET") return serveMediaFile(request, env, sql, mediaId);

    if (action === "like" && method === "POST") {
      const viewer = requireUser(await getViewer(request, env, sql));
      const exists = await sql`
        DELETE FROM likes WHERE media_id = ${mediaId} AND user_id = ${viewer.id}
        RETURNING media_id
      `;
      if (!exists.length) {
        await sql`
          INSERT INTO likes (media_id, user_id)
          VALUES (${mediaId}, ${viewer.id})
          ON CONFLICT (media_id, user_id) DO NOTHING
        `;
      }
      const rows = await sql`SELECT COUNT(*)::int AS count FROM likes WHERE media_id = ${mediaId}`;
      const liked = !exists.length;
      return json({ liked, count: rows[0].count });
    }

    if (action === "comments" && method === "GET") {
      const rows = await sql`
        SELECT c.id, c.body, c.created_at, u.id AS user_id, u.username, u.role
        FROM comments c JOIN users u ON u.id = c.user_id
        WHERE c.media_id = ${mediaId}
        ORDER BY c.created_at ASC LIMIT 100
      `;
      return json({ comments: rows });
    }

    if (action === "comments" && method === "POST") {
      const viewer = requireUser(await getViewer(request, env, sql));
      const body = await readJson(request);
      const comment = String(body.body || "").trim();
      if (!comment || comment.length > 2000) {
        throw new HttpError(400, "Komen mesti 1 hingga 2,000 aksara.");
      }
      const rows = await sql`
        INSERT INTO comments (media_id, user_id, body)
        VALUES (${mediaId}, ${viewer.id}, ${comment})
        RETURNING id, body, created_at
      `;
      return json({ comment: { ...rows[0], user_id: viewer.id, username: viewer.username, role: viewer.role } }, 201);
    }
  }

  const commentMatch = /^\/api\/comments\/([0-9a-f-]+)$/.exec(path);
  if (commentMatch && method === "DELETE") {
    const viewer = requireUser(await getViewer(request, env, sql));
    const rows = await sql`SELECT user_id FROM comments WHERE id = ${commentMatch[1]} LIMIT 1`;
    if (!rows[0]) throw new HttpError(404, "Komen tidak ditemui.");
    if (rows[0].user_id !== viewer.id && !isAdmin(viewer)) {
      throw new HttpError(403, "Anda tidak dibenarkan memadam komen ini.");
    }
    await sql`DELETE FROM comments WHERE id = ${commentMatch[1]}`;
    return json({ ok: true });
  }

  if (path === "/api/media" && method === "POST") {
    const viewer = requireUser(await getViewer(request, env, sql));
    if (!env.MEDIA_BUCKET) throw new HttpError(503, "Storan R2 belum dikonfigurasi.");
    let form;
    try {
      form = await request.formData();
    } catch {
      throw new HttpError(400, "Borang muat naik tidak sah.");
    }
    const file = form.get("file");
    if (!file || typeof file.arrayBuffer !== "function" || typeof file.size !== "number") {
      throw new HttpError(400, "Pilih fail untuk dimuat naik.");
    }
    if (file.size < 1 || file.size > MAX_UPLOAD_BYTES) {
      throw new HttpError(413, "Saiz fail mesti tidak melebihi 25 MiB.");
    }
    const title = String(form.get("title") || "").trim();
    const description = String(form.get("description") || "").trim();
    if (!title || title.length > 120 || description.length > 1000) {
      throw new HttpError(400, "Tajuk wajib diisi (maksimum 120 aksara); keterangan maksimum 1,000 aksara.");
    }
    const mimeType = String(file.type || "").toLowerCase();
    const kind = mediaKind(mimeType);
    const supportedTypes = new Set([
      "image/jpeg", "image/png", "image/gif", "image/webp",
      "audio/mpeg", "audio/wav", "audio/ogg", "audio/webm", "audio/mp4",
      "application/pdf",
    ]);
    if (!kind || !supportedTypes.has(mimeType)) {
      throw new HttpError(415, "Format fail ini tidak disokong.");
    }
    const content = await file.arrayBuffer();
    if (!validateMediaSignature(kind, mimeType, new Uint8Array(content))) {
      throw new HttpError(415, "Kandungan fail tidak sepadan dengan format yang dipilih.");
    }
    const id = crypto.randomUUID();
    const objectKey = `${viewer.id}/${id}`;
    await env.MEDIA_BUCKET.put(objectKey, content, { httpMetadata: { contentType: mimeType } });
    try {
      const rows = await sql`
        INSERT INTO media (id, owner_id, title, description, kind, mime_type, size_bytes, object_key)
        VALUES (${id}, ${viewer.id}, ${title}, ${description}, ${kind}, ${mimeType}, ${file.size}, ${objectKey})
        RETURNING id, title, description, kind, mime_type, size_bytes, created_at
      `;
      return json({ media: { ...rows[0], owner_id: viewer.id, owner_username: viewer.username, likes_count: 0, comments_count: 0, liked: false } }, 201);
    } catch (error) {
      await env.MEDIA_BUCKET.delete(objectKey);
      throw error;
    }
  }

  if (mediaMatch && !mediaMatch[2] && method === "DELETE") {
    const viewer = requireUser(await getViewer(request, env, sql));
    const rows = await sql`
      SELECT id, owner_id, object_key FROM media WHERE id = ${mediaMatch[1]} LIMIT 1
    `;
    if (!rows[0]) throw new HttpError(404, "Kandungan tidak ditemui.");
    if (rows[0].owner_id !== viewer.id && !isAdmin(viewer)) {
      throw new HttpError(403, "Anda hanya boleh memadam kandungan sendiri.");
    }
    await sql`DELETE FROM media WHERE id = ${mediaMatch[1]}`;
    if (env.MEDIA_BUCKET) await env.MEDIA_BUCKET.delete(rows[0].object_key);
    return json({ ok: true });
  }

  throw new HttpError(404, "Laluan API tidak ditemui.");
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) {
      return env.ASSETS.fetch(request);
    }
    try {
      return await handleApi(request, env);
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message }, error.status);
      console.error("Ruang Baca API error:", error);
      return json({ error: "Ralat pelayan. Sila cuba lagi." }, 500);
    }
  },
};
