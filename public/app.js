const state = { user: null, kind: "all", media: [], openComments: new Set() };
const grid = document.querySelector("#library-grid");
const loading = document.querySelector("#loading-state");
const empty = document.querySelector("#empty-state");
const notice = document.querySelector("#notice");
const search = document.querySelector("#search-input");
const authDialog = document.querySelector("#auth-dialog");
const uploadDialog = document.querySelector("#upload-dialog");
let authMode = "login";
let toastTimer;

const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[char]));

async function api(path, options = {}) {
  const response = await fetch(path, { credentials: "same-origin", ...options });
  const contentType = response.headers.get("content-type") || "";
  const result = contentType.includes("application/json") ? await response.json() : null;
  if (!response.ok) throw new Error(result?.error || `Permintaan gagal (${response.status}).`);
  return result;
}

function showToast(message) {
  const toast = document.querySelector("#toast");
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("visible"), 3000);
}

function showNotice(message) {
  notice.textContent = message;
  notice.classList.remove("hidden");
}

function updateAccount() {
  const name = document.querySelector("#account-label");
  const login = document.querySelector("#login-open");
  const register = document.querySelector("#register-open");
  const upload = document.querySelector("#upload-open");
  const logout = document.querySelector("#logout-button");
  name.textContent = state.user ? `${state.user.username}${state.user.role === "admin" ? " · Superadmin" : ""}` : "";
  login.classList.toggle("hidden", Boolean(state.user));
  register.classList.toggle("hidden", Boolean(state.user));
  upload.classList.toggle("hidden", !state.user);
  logout.classList.toggle("hidden", !state.user);
}

function dateLabel(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("ms-MY", { day: "numeric", month: "short", year: "numeric" });
}

function matchesSearch(media, query) {
  if (!query) return true;
  return [media.title, media.description, media.owner_username].some((value) => String(value || "").toLowerCase().includes(query));
}

function visualMarkup(media) {
  const fileUrl = `/api/media/${encodeURIComponent(media.id)}/file`;
  if (media.kind === "image") {
    return `<div class="card-visual"><img src="${fileUrl}" alt="${escapeHtml(media.title)}" loading="lazy"><span class="card-kind">Gambar</span></div>`;
  }
  if (media.kind === "audio") {
    return `<div class="card-visual visual-audio"><span class="audio-art"></span><span class="audio-note" aria-hidden="true">♪</span><span class="card-kind">Audio</span></div>`;
  }
  return `<div class="card-visual visual-pdf"><div class="pdf-sheet" aria-hidden="true"><span></span><span></span><span></span><span></span></div><span class="card-kind">Buku &amp; PDF</span><a class="visual-link" href="${fileUrl}" target="_blank" rel="noopener">Buka dokumen ↗</a></div>`;
}

function cardMarkup(media) {
  const canDelete = state.user && (state.user.id === media.owner_id || state.user.role === "admin");
  const fileUrl = `/api/media/${encodeURIComponent(media.id)}/file`;
  const audio = media.kind === "audio"
    ? `<audio class="audio-player" controls preload="none" src="${fileUrl}">Pelayar anda tidak menyokong audio.</audio>`
    : "";
  const pdf = media.kind === "pdf"
    ? `<a class="pdf-link" href="${fileUrl}" target="_blank" rel="noopener">Buka / muat turun PDF <span aria-hidden="true">↗</span></a>`
    : "";
  const comments = state.openComments.has(media.id)
    ? `<div class="comments" data-comments-for="${escapeHtml(media.id)}"><div class="comments-list">Memuatkan komen…</div>${state.user
      ? `<form class="comment-form"><input name="body" maxlength="2000" placeholder="Tulis komen…" aria-label="Tulis komen" required><button type="submit">Hantar</button></form>`
      : `<button class="action-button comment-login" type="button">Log masuk untuk komen</button>`}</div>`
    : "";
  return `<article class="media-card" data-card="${escapeHtml(media.id)}">
    ${visualMarkup(media)}
    <div class="card-content">
      <div class="card-meta"><span>${escapeHtml(dateLabel(media.created_at))}</span><span class="card-owner">oleh ${escapeHtml(media.owner_username)}</span></div>
      <h3 class="card-title" title="${escapeHtml(media.title)}">${escapeHtml(media.title)}</h3>
      <p class="card-description">${escapeHtml(media.description || "")}</p>
      ${audio}${pdf}
    </div>
    <div class="card-actions">
      <button class="action-button like-button ${media.liked ? "liked" : ""}" type="button" aria-label="Suka kandungan ini" aria-pressed="${Boolean(media.liked)}"><span aria-hidden="true">${media.liked ? "♥" : "♡"}</span><span class="like-count">${Number(media.likes_count) || 0}</span></button>
      <button class="action-button comments-button" type="button"><span aria-hidden="true">▱</span><span class="comment-count">${Number(media.comments_count) || 0} komen</span></button>
      ${canDelete ? `<button class="action-button delete-button" type="button" aria-label="Padam kandungan">Padam ×</button>` : ""}
    </div>
    ${comments}
  </article>`;
}

function renderMedia() {
  const query = search.value.trim().toLowerCase();
  const media = state.media.filter((item) => (state.kind === "all" || item.kind === state.kind) && matchesSearch(item, query));
  grid.innerHTML = media.map(cardMarkup).join("");
  document.querySelector("#all-count").textContent = String(state.media.length);
  loading.classList.add("hidden");
  empty.classList.toggle("hidden", media.length > 0);
  grid.classList.toggle("hidden", media.length === 0);
  if (media.length === 0 && state.media.length > 0) {
    document.querySelector("#empty-state h3").textContent = "Tiada hasil ditemui.";
    document.querySelector("#empty-state p").textContent = "Cuba kata carian atau kategori yang lain.";
    document.querySelector("#empty-state [data-open-upload]").classList.add("hidden");
  } else {
    document.querySelector("#empty-state h3").textContent = "Rak ini masih kosong.";
    document.querySelector("#empty-state p").textContent = "Jadilah yang pertama berkongsi sesuatu dengan komuniti.";
    document.querySelector("#empty-state [data-open-upload]").classList.remove("hidden");
  }
  for (const id of state.openComments) loadComments(id);
}

async function loadLibrary() {
  loading.classList.remove("hidden");
  notice.classList.add("hidden");
  try {
    const [account, collection] = await Promise.all([
      api("/api/me"),
      api(`/api/media?kind=${encodeURIComponent(state.kind)}`),
    ]);
    state.user = account.user;
    state.media = collection.media;
    updateAccount();
    renderMedia();
  } catch (error) {
    loading.classList.add("hidden");
    grid.classList.add("hidden");
    empty.classList.add("hidden");
    showNotice(`${error.message} Semak konfigurasi Neon dan jalankan schema.sql sebelum menggunakan aplikasi.`);
  }
}

async function loadComments(mediaId) {
  const container = document.querySelector(`[data-comments-for="${CSS.escape(mediaId)}"]`);
  if (!container) return;
  const list = container.querySelector(".comments-list");
  try {
    const result = await api(`/api/media/${encodeURIComponent(mediaId)}/comments`);
    if (!container.isConnected) return;
    list.innerHTML = result.comments.length ? result.comments.map((comment) => {
      const canDelete = state.user && (state.user.id === comment.user_id || state.user.role === "admin");
      return `<div class="comment-item"><span class="comment-author">${escapeHtml(comment.username)}</span> <span>${escapeHtml(comment.body)}</span>${canDelete ? `<button class="comment-remove" type="button" data-comment-id="${escapeHtml(comment.id)}" aria-label="Padam komen">×</button>` : ""}</div>`;
    }).join("") : `<div class="comment-item">Belum ada komen. Mulakan perbualan.</div>`;
  } catch (error) {
    if (container.isConnected) list.textContent = error.message;
  }
}

function openAuth(mode = "login") {
  setAuthMode(mode);
  document.querySelector("#auth-error").classList.add("hidden");
  authDialog.showModal();
}

function setAuthMode(mode) {
  authMode = mode;
  const registering = mode === "register";
  document.querySelector("#auth-title").textContent = registering ? "Cipta akaun" : "Log masuk";
  document.querySelector("#auth-submit").textContent = registering ? "Daftar akaun" : "Log masuk";
  document.querySelector("#username-field").classList.toggle("hidden", !registering);
  document.querySelector("#setup-key-field").classList.toggle("hidden", !registering);
  document.querySelector("#login-tab").classList.toggle("active", !registering);
  document.querySelector("#register-tab").classList.toggle("active", registering);
  document.querySelector("#auth-form").elements.password.autocomplete = registering ? "new-password" : "current-password";
  document.querySelector("#auth-error").classList.add("hidden");
}

function showUpload() {
  if (!state.user) {
    openAuth("login");
    showToast("Log masuk atau daftar akaun untuk memuat naik.");
    return;
  }
  document.querySelector("#upload-error").classList.add("hidden");
  uploadDialog.showModal();
}

document.querySelector("#year").textContent = new Date().getFullYear();
document.querySelector("#login-open").addEventListener("click", () => openAuth("login"));
document.querySelector("#register-open").addEventListener("click", () => openAuth("register"));
document.querySelector("#upload-open").addEventListener("click", showUpload);
document.querySelector("#hero-upload").addEventListener("click", showUpload);
document.querySelectorAll("[data-open-upload]").forEach((button) => button.addEventListener("click", showUpload));
document.querySelector("#login-tab").addEventListener("click", () => setAuthMode("login"));
document.querySelector("#register-tab").addEventListener("click", () => setAuthMode("register"));
document.querySelectorAll("[data-close-dialog]").forEach((button) => button.addEventListener("click", () => button.closest("dialog").close()));
document.querySelectorAll(".modal").forEach((dialog) => dialog.addEventListener("click", (event) => {
  if (event.target === dialog) dialog.close();
}));

document.querySelector("#auth-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = document.querySelector("#auth-submit");
  const error = document.querySelector("#auth-error");
  submit.disabled = true;
  error.classList.add("hidden");
  try {
    const data = Object.fromEntries(new FormData(form));
    const result = await api(`/api/${authMode === "register" ? "register" : "login"}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(data),
    });
    state.user = result.user;
    updateAccount();
    authDialog.close();
    form.reset();
    showToast(authMode === "register" ? "Akaun berjaya didaftarkan. Selamat datang!" : "Selamat kembali!");
    await loadLibrary();
  } catch (requestError) {
    error.textContent = requestError.message;
    error.classList.remove("hidden");
  } finally {
    submit.disabled = false;
  }
});

document.querySelector("#logout-button").addEventListener("click", async () => {
  try {
    await api("/api/logout", { method: "POST" });
    state.user = null;
    updateAccount();
    renderMedia();
    showToast("Anda telah log keluar.");
  } catch (error) {
    showToast(error.message);
  }
});

document.querySelector("#upload-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = document.querySelector("#upload-submit");
  const error = document.querySelector("#upload-error");
  submit.disabled = true;
  submit.textContent = "Sedang memuat naik…";
  error.classList.add("hidden");
  try {
    await api("/api/media", { method: "POST", body: new FormData(form) });
    uploadDialog.close();
    form.reset();
    showToast("Kandungan anda berjaya dimuat naik.");
    await loadLibrary();
  } catch (requestError) {
    error.textContent = requestError.message;
    error.classList.remove("hidden");
  } finally {
    submit.disabled = false;
    submit.innerHTML = 'Muat naik ke perpustakaan <span aria-hidden="true">↗</span>';
  }
});

document.querySelector("#file-input").addEventListener("change", (event) => {
  const file = event.currentTarget.files[0];
  if (file) document.querySelector("#file-hint").textContent = `${file.name} · ${(file.size / (1024 * 1024)).toFixed(1)} MiB`;
});

document.querySelectorAll(".filter-chip").forEach((button) => button.addEventListener("click", async () => {
  if (state.kind === button.dataset.kind) return;
  state.kind = button.dataset.kind;
  document.querySelectorAll(".filter-chip").forEach((chip) => chip.classList.toggle("active", chip === button));
  await loadLibrary();
}));

search.addEventListener("input", renderMedia);
document.addEventListener("keydown", (event) => {
  if (event.key === "/" && !["INPUT", "TEXTAREA"].includes(document.activeElement.tagName)) {
    event.preventDefault();
    search.focus();
  }
});

grid.addEventListener("click", async (event) => {
  const card = event.target.closest("[data-card]");
  if (!card) return;
  const id = card.dataset.card;
  if (event.target.closest(".like-button")) {
    if (!state.user) return openAuth("login");
    try {
      await api(`/api/media/${encodeURIComponent(id)}/like`, { method: "POST" });
      await loadLibrary();
    } catch (error) {
      showToast(error.message);
    }
  } else if (event.target.closest(".comments-button")) {
    state.openComments.has(id) ? state.openComments.delete(id) : state.openComments.add(id);
    renderMedia();
  } else if (event.target.closest(".comment-login")) {
    openAuth("login");
  } else if (event.target.closest(".delete-button")) {
    if (!window.confirm("Padam kandungan ini daripada perpustakaan? Tindakan ini tidak boleh dibatalkan.")) return;
    try {
      await api(`/api/media/${encodeURIComponent(id)}`, { method: "DELETE" });
      state.openComments.delete(id);
      showToast("Kandungan telah dipadam.");
      await loadLibrary();
    } catch (error) {
      showToast(error.message);
    }
  }
});

grid.addEventListener("submit", async (event) => {
  const form = event.target.closest(".comment-form");
  if (!form) return;
  event.preventDefault();
  const id = form.closest("[data-card]").dataset.card;
  const input = form.elements.body;
  try {
    await api(`/api/media/${encodeURIComponent(id)}/comments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: input.value }),
    });
    input.value = "";
    await loadComments(id);
    const media = state.media.find((item) => item.id === id);
    if (media) media.comments_count = Number(media.comments_count) + 1;
    cardCountUpdate(id);
  } catch (error) {
    showToast(error.message);
  }
});

function cardCountUpdate(id) {
  const card = grid.querySelector(`[data-card="${CSS.escape(id)}"]`);
  const media = state.media.find((item) => item.id === id);
  if (card && media) card.querySelector(".comment-count").textContent = `${media.comments_count} komen`;
}

grid.addEventListener("click", async (event) => {
  const button = event.target.closest(".comment-remove");
  if (!button) return;
  try {
    await api(`/api/comments/${encodeURIComponent(button.dataset.commentId)}`, { method: "DELETE" });
    const card = button.closest("[data-card]");
    const media = state.media.find((item) => item.id === card.dataset.card);
    if (media) media.comments_count = Math.max(0, Number(media.comments_count) - 1);
    await loadComments(card.dataset.card);
    cardCountUpdate(card.dataset.card);
  } catch (error) {
    showToast(error.message);
  }
});

loadLibrary();
