"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { usePathname, useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { pathToScope, scopeToPath } from "@/lib/scope";
import { createZip, uniqueName } from "@/lib/zip";

/* ---------- Design-time configuration (was DC editor props) ---------- */
const GRID_COLUMNS = 5; // 2–8
const SHOW_PROMPT_OVERLAY = true;
const SORT_NEWEST_FIRST = true;

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const SERIF = "var(--font-serif), serif";
const SANS = "var(--font-sans), sans-serif";
const MONO = "var(--font-mono), monospace";

/** How long signed image URLs stay valid (seconds). */
const SIGNED_URL_TTL = 60 * 60 * 6;

/* ---------- Types ---------- */
type Item = {
  id: string;
  ts: number;
  prompt: string;
  fav: boolean;
  name: string;
  url: string;
  storagePath: string;
  owned: boolean; // uploaded by the current user (can edit/delete)
  uploaderId: string;
  uploader: string; // display name / email
  uploaderAvatar: string | null;
  pending?: boolean; // shown optimistically while uploading
};

type ImageRow = {
  id: string;
  user_id: string;
  storage_path: string;
  name: string;
  prompt: string;
  fav: boolean;
  taken_at: string;
  sha256: string | null;
};

type ProfileRow = {
  id: string;
  display_name: string | null;
  email: string | null;
  avatar_url: string | null;
};

type Expanded = Record<string, boolean>;

/* ---------- PNG prompt metadata parser ---------- */

/**
 * Build a clean prompt from a parsed NovelAI `Comment` JSON blob:
 * only the base prompt and any character prompts — no negatives, seed, or
 * other generation settings. Returns "" when nothing usable is found.
 */
function buildNaiPrompt(json: unknown): string {
  if (!json || typeof json !== "object") return "";
  const j = json as Record<string, unknown>;

  const caption =
    (j.v4_prompt as { caption?: Record<string, unknown> } | undefined)
      ?.caption;

  let base = "";
  if (caption && typeof caption.base_caption === "string")
    base = caption.base_caption.trim();
  else if (typeof j.prompt === "string") base = j.prompt.trim();

  const chars: string[] = [];
  const charCaptions = caption?.char_captions;
  if (Array.isArray(charCaptions)) {
    charCaptions.forEach((c) => {
      const cap = (c as { char_caption?: unknown })?.char_caption;
      if (typeof cap === "string" && cap.trim()) chars.push(cap.trim());
    });
  }

  const parts: string[] = [];
  if (base) parts.push(base);
  chars.forEach((c, i) => {
    const label = chars.length > 1 ? `Character ${i + 1}` : "Character";
    parts.push(`${label}: ${c}`);
  });
  return parts.join("\n\n");
}

async function parsePngPrompt(blob: Blob): Promise<string | null> {
  try {
    const buf = new Uint8Array(
      await blob.slice(0, Math.min(blob.size, 512 * 1024)).arrayBuffer(),
    );
    if (buf[0] !== 0x89 || buf[1] !== 0x50) return null;
    const td = new TextDecoder();
    let i = 8;
    let description: string | null = null;
    let comment: string | null = null;
    let parameters: string | null = null;
    while (i + 12 <= buf.length) {
      const len =
        ((buf[i] << 24) |
          (buf[i + 1] << 16) |
          (buf[i + 2] << 8) |
          buf[i + 3]) >>>
        0;
      const type = td.decode(buf.subarray(i + 4, i + 8));
      if (type === "tEXt" || type === "iTXt") {
        const data = buf.subarray(i + 8, i + 8 + len);
        const z = data.indexOf(0);
        if (z > 0) {
          const kw = td.decode(data.subarray(0, z));
          let body = data.subarray(z + 1);
          if (type === "iTXt") {
            let j = 2;
            let nulls = 0;
            while (j < body.length && nulls < 2) {
              if (body[j] === 0) nulls++;
              j++;
            }
            body = body.subarray(j);
          }
          const text = td.decode(body).trim();
          if (kw === "Description" && text) description = text;
          else if (kw === "Comment" && text) comment = text;
          else if (kw === "parameters" && text) parameters = text;
        }
      }
      if (type === "IDAT") break;
      i += 12 + len;
    }

    // Prefer the NovelAI Comment JSON — base prompt + character prompt(s) only.
    if (comment) {
      try {
        const built = buildNaiPrompt(JSON.parse(comment));
        if (built) return built;
      } catch {
        /* not JSON — fall through to the other fields */
      }
    }
    if (description) return description;
    if (parameters) return parameters.split("\nNegative prompt:")[0];
    if (comment) return comment;
    return null;
  } catch {
    return null;
  }
}

/**
 * Split a stored prompt into display segments. The base prompt has no label;
 * character prompts (written as "Character: …" / "Character N: …") get one.
 */
type PromptSegment = { label: string | null; text: string };
function splitPromptSegments(prompt: string): PromptSegment[] {
  return prompt.split(/\n\n+/).map((block) => {
    const m = block.match(/^(Character(?: \d+)?): ([\s\S]*)$/);
    return m ? { label: m[1], text: m[2] } : { label: null, text: block };
  });
}

/** SHA-256 hex digest of a file's bytes (for duplicate detection). */
async function sha256Hex(blob: Blob): Promise<string | null> {
  try {
    if (!crypto?.subtle) return null;
    const buf = await blob.arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", buf);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    return null;
  }
}

/**
 * Text for the grid-tile caption: the character prompt(s) if present,
 * otherwise fall back to the base prompt.
 */
function characterCaption(prompt: string): string {
  const segs = splitPromptSegments(prompt);
  const chars = segs.filter((s) => s.label).map((s) => s.text);
  if (chars.length) return chars.join(" · ");
  const base = segs.find((s) => !s.label);
  return base ? base.text : "";
}

/* ---------- Filtering (shared by the render pass and keyboard nav) ---------- */
function filterItems(
  items: Item[],
  search: string,
  favOnly: boolean,
  scope: string,
): Item[] {
  const q = search.trim().toLowerCase();
  return items.filter((it) => {
    if (favOnly && !it.fav) return false;
    if (
      q &&
      !(it.prompt || "").toLowerCase().includes(q) &&
      !(it.name || "").toLowerCase().includes(q)
    )
      return false;
    const d = new Date(it.ts);
    if (scope === "all") return true;
    const [kind, key] = scope.split("|");
    if (kind === "y") return String(d.getFullYear()) === key;
    if (kind === "m") return d.getFullYear() + "-" + d.getMonth() === key;
    if (kind === "d")
      return d.getFullYear() + "-" + d.getMonth() + "-" + d.getDate() === key;
    return true;
  });
}

/** Round uploader avatar — the profile picture, or initials as a fallback. */
function Avatar({
  name,
  url,
  size,
}: {
  name: string;
  url: string | null;
  size: number;
}) {
  if (url) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={url}
        alt={name}
        referrerPolicy="no-referrer"
        style={{
          width: size,
          height: size,
          borderRadius: "50%",
          objectFit: "cover",
          display: "block",
          border: "1px solid rgba(255,255,255,.15)",
        }}
      />
    );
  }
  const initial = (name || "?").trim().slice(0, 1).toUpperCase();
  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: "50%",
        background: "#33285e",
        color: "#cdc0ff",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        fontSize: Math.round(size * 0.48),
        fontWeight: 600,
        fontFamily: SANS,
        border: "1px solid rgba(255,255,255,.12)",
      }}
    >
      {initial}
    </div>
  );
}

export default function Archive({
  userId,
  userEmail,
}: {
  userId: string;
  userEmail: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  // The current date view is driven by the URL (/, /y/2026, /y/2026/7/15…).
  const scope = pathToScope(pathname.split("/").filter(Boolean)) ?? "all";
  const go = useCallback(
    (s: string) => router.push(scopeToPath(s)),
    [router],
  );

  const [items, setItems] = useState<Item[]>([]);
  const [search, setSearch] = useState("");
  const [favOnly, setFavOnly] = useState(false);
  const [expanded, setExpanded] = useState<Expanded>({});
  const [dragging, setDragging] = useState(0);
  const [lightboxId, setLightboxId] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(0); // count of in-flight uploads
  const [error, setError] = useState<string | null>(null);
  const [addModal, setAddModal] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // Multi-select: pick several tiles to download or delete in one go.
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkConfirmDelete, setBulkConfirmDelete] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [bulkDownloading, setBulkDownloading] = useState(false);

  // One Supabase client for the component's lifetime.
  const supabaseRef = useRef<ReturnType<typeof createClient> | null>(null);
  if (!supabaseRef.current) supabaseRef.current = createClient();
  const supabase = supabaseRef.current;

  // Local preview object URLs for optimistic (uploading) tiles.
  const pendingUrlsRef = useRef<string[]>([]);
  // Content hashes already in this account (for duplicate detection).
  const hashesRef = useRef<Set<string>>(new Set());

  /* ---------- Supabase data layer ---------- */
  const loadAll = useCallback(async () => {
    const { data, error } = await supabase
      .from("images")
      .select("id, user_id, storage_path, name, prompt, fav, taken_at, sha256")
      .order("taken_at", { ascending: false });
    if (error) {
      setError(error.message);
      setReady(true);
      return;
    }
    const rows = (data ?? []) as ImageRow[];
    // Only hash our own images for duplicate detection (dedup is per-user).
    hashesRef.current = new Set(
      rows
        .filter((r) => r.user_id === userId)
        .map((r) => r.sha256)
        .filter((h): h is string => !!h),
    );

    // Uploader identities (name / avatar) for attribution.
    const { data: profs } = await supabase
      .from("profiles")
      .select("id, display_name, email, avatar_url");
    const profById: Record<string, ProfileRow> = {};
    (profs as ProfileRow[] | null)?.forEach((p) => {
      profById[p.id] = p;
    });

    // Resolve a signed URL for each stored file.
    const urlByPath: Record<string, string> = {};
    if (rows.length) {
      const { data: signed } = await supabase.storage
        .from("images")
        .createSignedUrls(
          rows.map((r) => r.storage_path),
          SIGNED_URL_TTL,
        );
      signed?.forEach((s) => {
        if (s.path && s.signedUrl) urlByPath[s.path] = s.signedUrl;
      });
    }

    const next: Item[] = rows.map((r) => {
      const p = profById[r.user_id];
      return {
        id: r.id,
        ts: Date.parse(r.taken_at),
        prompt: r.prompt,
        fav: r.fav,
        name: r.name,
        url: urlByPath[r.storage_path] ?? "",
        storagePath: r.storage_path,
        owned: r.user_id === userId,
        uploaderId: r.user_id,
        uploader: p?.display_name || p?.email || "Unknown",
        uploaderAvatar: p?.avatar_url ?? null,
      };
    });
    next.sort((a, b) => b.ts - a.ts);
    setItems(next);
    setReady(true);
    // Every item now has a real signed URL; release the local previews.
    if (pendingUrlsRef.current.length) {
      pendingUrlsRef.current.forEach((u) => URL.revokeObjectURL(u));
      pendingUrlsRef.current = [];
    }
    if (next.length) {
      const d = new Date(next[0].ts);
      const yk = "y" + d.getFullYear();
      const mk = "m" + d.getFullYear() + "-" + d.getMonth();
      setExpanded((prev) => ({ ...prev, [yk]: true, [mk]: true }));
    }
  }, [supabase, userId]);

  const addFiles = useCallback(
    async (files: File[]) => {
      setError(null);

      // Hash first and drop anything already in the archive (or repeated within
      // this same drop) so the same image can't be added twice.
      const seen = new Set(hashesRef.current);
      let dupes = 0;
      const jobs: {
        file: File;
        id: string;
        url: string;
        path: string;
        hash: string | null;
      }[] = [];
      for (const f of files) {
        const hash = await sha256Hex(f);
        if (hash && seen.has(hash)) {
          dupes++;
          continue;
        }
        if (hash) seen.add(hash);
        const id =
          typeof crypto !== "undefined" && crypto.randomUUID
            ? crypto.randomUUID()
            : Date.now() + "-" + Math.random().toString(36).slice(2);
        const url = URL.createObjectURL(f);
        pendingUrlsRef.current.push(url);
        const ext = (f.name.split(".").pop() || "png").toLowerCase();
        jobs.push({ file: f, id, url, path: `${userId}/${id}.${ext}`, hash });
      }

      if (dupes) {
        setError(
          `${dupes} image${dupes === 1 ? "" : "s"} already in your archive — skipped.`,
        );
      }
      if (!jobs.length) return;

      setBusy((n) => n + jobs.length);

      // Show the tiles immediately from the local previews.
      const pendingItems: Item[] = jobs.map((j) => ({
        id: j.id,
        ts: j.file.lastModified || Date.now(),
        prompt: "",
        fav: false,
        name: j.file.name,
        url: j.url,
        storagePath: j.path,
        owned: true,
        uploaderId: userId,
        uploader: "You",
        uploaderAvatar: null,
        pending: true,
      }));
      setItems((prev) =>
        [...pendingItems, ...prev].sort((a, b) => b.ts - a.ts),
      );
      // Make sure the tree is expanded to where the new tiles land.
      const newest = new Date(Math.max(...pendingItems.map((p) => p.ts)));
      setExpanded((prev) => ({
        ...prev,
        ["y" + newest.getFullYear()]: true,
        ["m" + newest.getFullYear() + "-" + newest.getMonth()]: true,
      }));

      for (const j of jobs) {
        try {
          const prompt = await parsePngPrompt(j.file);

          const up = await supabase.storage
            .from("images")
            .upload(j.path, j.file, {
              contentType: j.file.type || "image/png",
              upsert: false,
            });
          if (up.error) throw up.error;

          const ins = await supabase.from("images").insert({
            id: j.id,
            storage_path: j.path,
            name: j.file.name,
            prompt: prompt || "",
            sha256: j.hash,
            taken_at: new Date(j.file.lastModified || Date.now()).toISOString(),
          });
          if (ins.error) {
            // Roll back the orphaned upload if the row insert failed.
            await supabase.storage.from("images").remove([j.path]);
            // 23505 = unique violation: a duplicate slipped through a race.
            if ((ins.error as { code?: string }).code === "23505") {
              setItems((prev) => prev.filter((it) => it.id !== j.id));
              setError("That image is already in your archive — skipped.");
              continue;
            }
            throw ins.error;
          }
          if (j.hash) hashesRef.current.add(j.hash);

          // Saved — drop the spinner on this tile (keeps its local preview).
          setItems((prev) =>
            prev.map((it) =>
              it.id === j.id
                ? { ...it, pending: false, prompt: prompt || "" }
                : it,
            ),
          );
        } catch (e) {
          setError(e instanceof Error ? e.message : "Upload failed");
          // Drop the failed tile and release its preview.
          setItems((prev) => prev.filter((it) => it.id !== j.id));
          URL.revokeObjectURL(j.url);
          pendingUrlsRef.current = pendingUrlsRef.current.filter(
            (u) => u !== j.url,
          );
        } finally {
          setBusy((n) => Math.max(0, n - 1));
        }
      }

      // Reconcile with the server (swaps previews for signed URLs).
      await loadAll();
    },
    [supabase, userId, loadAll],
  );

  const updateItem = useCallback(
    async (id: string, patch: { fav?: boolean; prompt?: string }) => {
      // Optimistic update, then persist.
      setItems((prev) =>
        prev.map((it) => (it.id === id ? { ...it, ...patch } : it)),
      );
      const { error } = await supabase.from("images").update(patch).eq("id", id);
      if (error) {
        setError(error.message);
        loadAll();
      }
    },
    [supabase, loadAll],
  );

  // Deletes the file + row and, on success, removes it from view. Returns
  // whether it succeeded so the caller can drive the confirm/animation UI.
  const deleteItem = useCallback(
    async (id: string): Promise<boolean> => {
      const it = items.find((i) => i.id === id);
      if (it) {
        await supabase.storage.from("images").remove([it.storagePath]);
      }
      const { error } = await supabase.from("images").delete().eq("id", id);
      if (error) {
        setError(error.message);
        return false;
      }
      setItems((prev) => prev.filter((i) => i.id !== id));
      return true;
    },
    [supabase, items],
  );

  /* ---------- Mount: load images, wire drag & drop ---------- */
  useEffect(() => {
    loadAll();

    const onDrag = (e: DragEvent) => {
      e.preventDefault();
      if (e.type === "dragenter") setDragging((n) => n + 1);
      if (e.type === "dragleave") setDragging((n) => Math.max(0, n - 1));
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      setDragging(0);
      const fs = Array.from(e.dataTransfer?.files ?? []).filter((f) =>
        f.type.startsWith("image/"),
      );
      if (fs.length) addFiles(fs);
    };
    window.addEventListener("dragenter", onDrag);
    window.addEventListener("dragover", onDrag);
    window.addEventListener("dragleave", onDrag);
    window.addEventListener("drop", onDrop);

    const pendingUrls = pendingUrlsRef;
    return () => {
      window.removeEventListener("dragenter", onDrag);
      window.removeEventListener("dragover", onDrag);
      window.removeEventListener("dragleave", onDrag);
      window.removeEventListener("drop", onDrop);
      pendingUrls.current.forEach((u) => URL.revokeObjectURL(u));
      pendingUrls.current = [];
    };
  }, [loadAll, addFiles]);

  /* ---------- Keyboard navigation for the lightbox ---------- */
  useEffect(() => {
    if (!lightboxId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setLightboxId(null);
        return;
      }
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        const flat = filterItems(items, search, favOnly, scope);
        const idx = flat.findIndex((it) => it.id === lightboxId);
        const next = flat[idx + (e.key === "ArrowRight" ? 1 : -1)];
        if (next) setLightboxId(next.id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightboxId, items, search, favOnly, scope]);

  // Reset the delete-confirmation whenever the open image changes / closes.
  useEffect(() => {
    setConfirmDelete(false);
    setDeleting(false);
  }, [lightboxId]);

  /* ---------- Derived view model (ported from renderVals) ---------- */
  const view = useMemo(() => {
    const cols = GRID_COLUMNS;
    const newestFirst = SORT_NEWEST_FIRST;
    const all = items;
    const flat = filterItems(all, search, favOnly, scope).slice();
    if (!newestFirst) flat.reverse();

    // Show per-tile uploader avatars only when the gallery has more than one.
    const multiUploader = new Set(all.map((i) => i.uploaderId)).size > 1;

    // Sidebar tree from ALL items
    const treeMap: Record<
      number,
      { count: number; months: Record<number, { count: number; days: Record<number, number> }> }
    > = {};
    all.forEach((it) => {
      const d = new Date(it.ts);
      const y = d.getFullYear();
      const m = d.getMonth();
      const dd = d.getDate();
      treeMap[y] = treeMap[y] || { count: 0, months: {} };
      treeMap[y].count++;
      const mo = (treeMap[y].months[m] = treeMap[y].months[m] || {
        count: 0,
        days: {},
      });
      mo.count++;
      mo.days[dd] = (mo.days[dd] || 0) + 1;
    });

    const sel = scope;
    const tree = Object.keys(treeMap)
      .sort((a, b) => Number(b) - Number(a))
      .map((yStr) => {
        const y = Number(yStr);
        const yk = "y|" + y;
        const ek = "y" + y;
        const months = Object.keys(treeMap[y].months)
          .sort((a, b) => Number(b) - Number(a))
          .map((mStr) => {
            const m = Number(mStr);
            const mk = "m|" + y + "-" + m;
            const mek = "m" + y + "-" + m;
            const days = Object.keys(treeMap[y].months[m].days)
              .sort((a, b) => Number(b) - Number(a))
              .map((ddStr) => {
                const dd = Number(ddStr);
                const dk = "d|" + y + "-" + m + "-" + dd;
                return {
                  key: dk,
                  label: MONTHS[m] + " " + dd + ", " + y,
                  count: treeMap[y].months[m].days[dd],
                  color: sel === dk ? "#b3a1ff" : "#a5a1bd",
                  bg: sel === dk ? "#1e1a33" : "transparent",
                  onSelect: () => go(dk),
                };
              });
            return {
              key: mek,
              label: MONTHS[m],
              count: treeMap[y].months[m].count,
              expanded: !!expanded[mek],
              chev: expanded[mek] ? "rotate(90deg)" : "none",
              color: sel === mk ? "#b3a1ff" : "#c3bfd8",
              days,
              onToggle: () =>
                setExpanded((st) => ({ ...st, [mek]: !st[mek] })),
              onSelect: (e: React.MouseEvent) => {
                e.stopPropagation();
                go(mk);
                setExpanded((st) => ({ ...st, [mek]: true }));
              },
            };
          });
        return {
          key: ek,
          label: String(y),
          count: treeMap[y].count,
          expanded: !!expanded[ek],
          chev: expanded[ek] ? "rotate(90deg)" : "none",
          color: sel === yk ? "#b3a1ff" : "#e9e7f2",
          months,
          onToggle: () => setExpanded((st) => ({ ...st, [ek]: !st[ek] })),
          onSelect: (e: React.MouseEvent) => {
            e.stopPropagation();
            go(yk);
            setExpanded((st) => ({ ...st, [ek]: true }));
          },
        };
      });

    // Day groups from filtered items
    const gmap = new Map<
      string,
      {
        key: string;
        ts: number;
        label: string;
        images: {
          id: string;
          url: string;
          fav: boolean;
          name: string;
          promptShort: string;
          pending: boolean;
          owned: boolean;
          uploader: string;
          uploaderAvatar: string | null;
          showAvatar: boolean;
          onOpen: () => void;
        }[];
      }
    >();
    flat.forEach((it) => {
      const d = new Date(it.ts);
      const key = d.getFullYear() + "-" + d.getMonth() + "-" + d.getDate();
      if (!gmap.has(key))
        gmap.set(key, {
          key,
          ts: it.ts,
          label:
            MONTHS[d.getMonth()] + " " + d.getDate() + ", " + d.getFullYear(),
          images: [],
        });
      gmap.get(key)!.images.push({
        id: it.id,
        url: it.url,
        fav: it.fav,
        name: it.name,
        promptShort: characterCaption(it.prompt || "").slice(0, 90) || it.name,
        pending: !!it.pending,
        owned: it.owned,
        uploader: it.uploader,
        uploaderAvatar: it.uploaderAvatar,
        showAvatar: multiUploader && !it.pending,
        onOpen: () => setLightboxId(it.id),
      });
    });
    const groups = Array.from(gmap.values()).map((g) => ({
      ...g,
      countLabel:
        g.images.length + (g.images.length === 1 ? " image" : " images"),
      onSelect: () => {
        const d = new Date(g.ts);
        go("d|" + d.getFullYear() + "-" + d.getMonth() + "-" + d.getDate());
      },
    }));

    // Scope title
    let scopeTitle = "All images";
    let scopeSub = flat.length + (flat.length === 1 ? " image" : " images");
    if (sel !== "all") {
      const [kind, key] = sel.split("|");
      if (kind === "y") scopeTitle = key;
      else {
        const p = key.split("-");
        scopeTitle =
          kind === "m"
            ? MONTHS[+p[1]] + " " + p[0]
            : MONTHS[+p[1]] + " " + p[2] + ", " + p[0];
      }
    }
    if (favOnly) scopeSub += " · favorites";
    if (search.trim()) scopeSub += " · “" + search.trim() + "”";

    // Breadcrumb trail for the current scope.
    const crumbs: { label: string; scope: string }[] = [
      { label: "All images", scope: "all" },
    ];
    if (sel !== "all") {
      const [kind, key] = sel.split("|");
      const p = key.split("-");
      const y = p[0];
      crumbs.push({ label: y, scope: "y|" + y });
      if (kind === "m" || kind === "d")
        crumbs.push({ label: MONTHS[+p[1]], scope: "m|" + y + "-" + p[1] });
      if (kind === "d")
        crumbs.push({
          label: p[2],
          scope: "d|" + y + "-" + p[1] + "-" + p[2],
        });
    }

    // Lightbox
    let lb: {
      url: string;
      name: string;
      dateLabel: string;
      timeLabel: string;
      promptSegments: PromptSegment[];
      favColor: string;
      favLabel: string;
      owned: boolean;
      uploader: string;
      uploaderAvatar: string | null;
    } | null = null;
    if (lightboxId) {
      const it = all.find((i) => i.id === lightboxId);
      if (it) {
        const d = new Date(it.ts);
        lb = {
          url: it.url,
          name: it.name,
          dateLabel:
            MONTHS[d.getMonth()] + " " + d.getDate() + ", " + d.getFullYear(),
          timeLabel: d.toLocaleTimeString([], {
            hour: "numeric",
            minute: "2-digit",
          }),
          promptSegments: splitPromptSegments(
            it.prompt || "No prompt metadata found in this file.",
          ),
          favColor: it.fav ? "#ffd166" : "#cfcbe4",
          favLabel: it.fav ? "★ Unfavorite" : "☆ Favorite",
          owned: it.owned,
          uploader: it.owned ? "You" : it.uploader,
          uploaderAvatar: it.uploaderAvatar,
        };
      }
    }

    return {
      totalLabel: all.length
        ? all.length +
          " images · " +
          tree.length +
          (tree.length === 1 ? " year" : " years")
        : "Your image generations",
      allBg: sel === "all" ? "#1e1a33" : "#181824",
      favBg: favOnly ? "#2a2410" : "#181824",
      favBorder: favOnly ? "#6b5c1e" : "#26263a",
      favColor: favOnly ? "#ffd166" : "#8b88a0",
      tree,
      groups,
      gridCols: cols,
      showPrompts: SHOW_PROMPT_OVERLAY,
      scopeTitle,
      scopeSub,
      crumbs,
      isEmpty: ready && flat.length === 0,
      emptyTitle: all.length === 0 ? "No images yet" : "Nothing matches",
      emptyBody:
        all.length === 0
          ? "Drag and drop your NovelAI generations anywhere on this page, or use the Add images button. Prompts are read automatically from PNG metadata."
          : "Try clearing the search, favorites filter, or date selection.",
      dragging: dragging > 0,
      lightbox: !!lb,
      lb,
    };
  }, [
    items,
    search,
    favOnly,
    scope,
    expanded,
    dragging,
    lightboxId,
    ready,
    go,
  ]);

  // On a deep link (e.g. /y/2026/7/15) expand the tree down to that scope.
  useEffect(() => {
    if (scope === "all") return;
    const [kind, key] = scope.split("|");
    const p = key.split("-");
    setExpanded((prev) => {
      const next = { ...prev, ["y" + p[0]]: true };
      if (kind === "m" || kind === "d") next["m" + p[0] + "-" + p[1]] = true;
      return next;
    });
  }, [scope]);

  /* ---------- Handlers ---------- */
  const onFileInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    const fs = Array.from(e.target.files || []);
    if (fs.length) {
      addFiles(fs);
      setAddModal(false);
    }
    e.target.value = "";
  };
  const onModalDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragging(0);
    const fs = Array.from(e.dataTransfer?.files ?? []).filter((f) =>
      f.type.startsWith("image/"),
    );
    if (fs.length) {
      addFiles(fs);
      setAddModal(false);
    }
  };
  const lbToggleFav = () => {
    const it = items.find((i) => i.id === lightboxId);
    if (it) updateItem(it.id, { fav: !it.fav });
  };
  // Force a real file download for one item. Signed URLs are cross-origin, so
  // we fetch to a blob to keep the original filename instead of navigating.
  const downloadOne = useCallback(async (it: Item) => {
    if (!it.url) return;
    try {
      const res = await fetch(it.url);
      const blob = await res.blob();
      const obj = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = obj;
      a.download = it.name || "image.png";
      a.click();
      URL.revokeObjectURL(obj);
    } catch {
      window.open(it.url, "_blank");
    }
  }, []);
  const lbDownload = () => {
    const it = items.find((i) => i.id === lightboxId);
    if (it) downloadOne(it);
  };
  const lbConfirmDelete = async () => {
    if (!lightboxId) return;
    setDeleting(true);
    const ok = await deleteItem(lightboxId);
    if (ok) {
      setLightboxId(null);
    } else {
      setDeleting(false);
      setConfirmDelete(false);
    }
  };

  /* ---------- Multi-select handlers ---------- */
  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const exitSelectMode = useCallback(() => {
    setSelectMode(false);
    setSelectedIds(new Set());
    setBulkConfirmDelete(false);
    setBulkDeleting(false);
  }, []);

  // Select every tile currently visible under the active filters/date scope.
  const selectAllVisible = useCallback(() => {
    const visible = filterItems(items, search, favOnly, scope);
    setSelectedIds(new Set(visible.map((i) => i.id)));
  }, [items, search, favOnly, scope]);

  const bulkDownload = useCallback(async () => {
    const chosen = items.filter((i) => selectedIds.has(i.id) && i.url);
    if (!chosen.length) return;
    setBulkDownloading(true);
    try {
      // A single pick just downloads the file directly; multiple are bundled
      // into one .zip so the user gets a single download.
      if (chosen.length === 1) {
        await downloadOne(chosen[0]);
        return;
      }
      const used = new Set<string>();
      const files: { name: string; data: Uint8Array }[] = [];
      for (const it of chosen) {
        try {
          const res = await fetch(it.url);
          const data = new Uint8Array(await res.arrayBuffer());
          const name = uniqueName(it.name || "image.png", used);
          used.add(name);
          files.push({ name, data });
        } catch {
          // Skip any image that fails to fetch; bundle the rest.
        }
      }
      if (!files.length) {
        setError("Couldn't download the selected images.");
        return;
      }
      const blob = createZip(files);
      const obj = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = obj;
      a.download = `novelai-images-${files.length}.zip`;
      a.click();
      URL.revokeObjectURL(obj);
    } finally {
      setBulkDownloading(false);
    }
  }, [items, selectedIds, downloadOne]);

  // Deletes only the selected images the current user owns.
  const bulkDelete = useCallback(async () => {
    const owned = items.filter((i) => selectedIds.has(i.id) && i.owned);
    if (!owned.length) return;
    setBulkDeleting(true);
    const paths = owned.map((i) => i.storagePath);
    const ids = owned.map((i) => i.id);
    await supabase.storage.from("images").remove(paths);
    const { error } = await supabase.from("images").delete().in("id", ids);
    if (error) {
      setError(error.message);
      setBulkDeleting(false);
      setBulkConfirmDelete(false);
      loadAll();
      return;
    }
    const removed = new Set(ids);
    setItems((prev) => prev.filter((i) => !removed.has(i.id)));
    exitSelectMode();
  }, [items, selectedIds, supabase, loadAll, exitSelectMode]);

  // Esc leaves selection mode (when the lightbox isn't the thing being closed).
  useEffect(() => {
    if (!selectMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !lightboxId) exitSelectMode();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectMode, lightboxId, exitSelectMode]);

  /* ---------- Styles ---------- */
  const S = {
    root: {
      display: "flex",
      height: "100vh",
      overflow: "hidden",
      background: "transparent",
    } as CSSProperties,
    aside: {
      width: 264,
      flexShrink: 0,
      display: "flex",
      flexDirection: "column",
      background: "rgba(15, 15, 23, 0.72)",
      borderRight: "1px solid rgba(255, 255, 255, 0.05)",
      backdropFilter: "blur(14px) saturate(125%)",
      WebkitBackdropFilter: "blur(14px) saturate(125%)",
    } as CSSProperties,
  };

  const selectedCount = selectedIds.size;
  const selectedOwnedCount = items.reduce(
    (n, i) => n + (selectedIds.has(i.id) && i.owned ? 1 : 0),
    0,
  );

  return (
    <div style={S.root}>
      {/* Sidebar */}
      <aside style={S.aside}>
        <div
          style={{
            padding: "22px 20px 16px",
            borderBottom: "1px solid #1f1f2e",
          }}
        >
          <div
            style={{
              fontFamily: SERIF,
              fontSize: 24,
              letterSpacing: ".2px",
              color: "#efecf9",
            }}
          >
            Archive
          </div>
          <div style={{ fontSize: 12, color: "#6c6987", marginTop: 3 }}>
            {view.totalLabel}
          </div>
        </div>

        <div
          style={{
            padding: "14px 14px 10px",
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          <input
            className="nai-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search prompts…"
            style={{
              width: "100%",
              background: "#181824",
              border: "1px solid #26263a",
              borderRadius: 8,
              padding: "8px 12px",
              color: "#e9e7f2",
              fontSize: 13,
              fontFamily: SANS,
              outline: "none",
            }}
          />
          <div style={{ display: "flex", gap: 6 }}>
            <button
              className="nai-btn"
              onClick={() => go("all")}
              style={{
                flex: 1,
                background: view.allBg,
                border: "1px solid #26263a",
                color: "#cfcbe4",
                borderRadius: 8,
                padding: "7px 0",
                fontSize: 12.5,
                fontFamily: SANS,
                cursor: "pointer",
              }}
            >
              All images
            </button>
            <button
              className="nai-btn"
              onClick={() => setFavOnly((v) => !v)}
              title="Show favorites only"
              style={{
                width: 40,
                background: view.favBg,
                border: "1px solid " + view.favBorder,
                color: view.favColor,
                borderRadius: 8,
                padding: "7px 0",
                fontSize: 13,
                cursor: "pointer",
              }}
            >
              ★
            </button>
          </div>
        </div>

        <nav
          style={{
            flex: 1,
            overflowY: "auto",
            padding: "4px 10px 20px",
          }}
        >
          {view.tree.map((yr) => (
            <div key={yr.key} style={{ animation: "fadeUp .25s ease both" }}>
              <div
                className="nai-row"
                onClick={yr.onToggle}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  padding: "8px 10px",
                  borderRadius: 8,
                  cursor: "pointer",
                  marginTop: 4,
                }}
              >
                <span
                  style={{
                    fontSize: 10,
                    color: "#5d5a75",
                    width: 10,
                    display: "inline-block",
                    transform: yr.chev,
                    transition: "transform .15s",
                  }}
                >
                  ▶
                </span>
                <span
                  onClick={yr.onSelect}
                  style={{
                    fontFamily: SERIF,
                    fontSize: 17,
                    color: yr.color,
                    flex: 1,
                  }}
                >
                  {yr.label}
                </span>
                <span
                  style={{
                    fontSize: 11,
                    color: "#5d5a75",
                    fontFamily: MONO,
                  }}
                >
                  {yr.count}
                </span>
              </div>
              {yr.expanded && (
                <div
                  style={{
                    marginLeft: 14,
                    borderLeft: "1px solid #1f1f2e",
                    paddingLeft: 6,
                  }}
                >
                  {yr.months.map((mo) => (
                    <div key={mo.key}>
                      <div
                        className="nai-row"
                        onClick={mo.onToggle}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 8,
                          padding: "6px 10px",
                          borderRadius: 7,
                          cursor: "pointer",
                        }}
                      >
                        <span
                          style={{
                            fontSize: 9,
                            color: "#5d5a75",
                            width: 9,
                            display: "inline-block",
                            transform: mo.chev,
                            transition: "transform .15s",
                          }}
                        >
                          ▶
                        </span>
                        <span
                          onClick={mo.onSelect}
                          style={{ fontSize: 13.5, color: mo.color, flex: 1 }}
                        >
                          {mo.label}
                        </span>
                        <span
                          style={{
                            fontSize: 10.5,
                            color: "#5d5a75",
                            fontFamily: MONO,
                          }}
                        >
                          {mo.count}
                        </span>
                      </div>
                      {mo.expanded && (
                        <div
                          style={{
                            marginLeft: 15,
                            borderLeft: "1px solid #1f1f2e",
                            paddingLeft: 4,
                          }}
                        >
                          {mo.days.map((dy) => (
                            <div
                              key={dy.key}
                              className="nai-row"
                              onClick={dy.onSelect}
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 8,
                                padding: "5px 10px",
                                borderRadius: 6,
                                cursor: "pointer",
                                background: dy.bg,
                              }}
                            >
                              <span
                                style={{
                                  fontSize: 12.5,
                                  color: dy.color,
                                  flex: 1,
                                }}
                              >
                                {dy.label}
                              </span>
                              <span
                                style={{
                                  fontSize: 10,
                                  color: "#5d5a75",
                                  fontFamily: MONO,
                                }}
                              >
                                {dy.count}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </nav>

        {/* Account */}
        <div
          style={{
            padding: "12px 16px",
            borderTop: "1px solid #1f1f2e",
            display: "flex",
            alignItems: "center",
            gap: 10,
          }}
        >
          <div style={{ flex: 1, minWidth: 0 }}>
            <div
              style={{
                fontSize: 12,
                color: "#a5a1bd",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
              title={userEmail}
            >
              {userEmail || "Signed in"}
            </div>
          </div>
          <form action="/auth/signout" method="post">
            <button
              type="submit"
              className="nai-btn"
              style={{
                background: "#181824",
                border: "1px solid #26263a",
                color: "#cfcbe4",
                borderRadius: 8,
                padding: "6px 12px",
                fontSize: 12,
                fontFamily: SANS,
                cursor: "pointer",
              }}
            >
              Sign out
            </button>
          </form>
        </div>
      </aside>

      {/* Main */}
      <main
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        <header
          style={{
            display: "flex",
            alignItems: "center",
            gap: 16,
            padding: "18px 28px",
            borderBottom: "1px solid rgba(255, 255, 255, 0.05)",
            background: "rgba(13, 13, 21, 0.55)",
            backdropFilter: "blur(14px) saturate(125%)",
            WebkitBackdropFilter: "blur(14px) saturate(125%)",
          }}
        >
          <div style={{ flex: 1, minWidth: 0 }}>
            {view.crumbs.length > 1 && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 4,
                  marginBottom: 3,
                  fontSize: 12,
                }}
              >
                {view.crumbs.map((c, i) => {
                  const last = i === view.crumbs.length - 1;
                  return (
                    <span
                      key={c.scope}
                      style={{ display: "flex", alignItems: "center", gap: 4 }}
                    >
                      {i > 0 && <span style={{ color: "#4f4c66" }}>›</span>}
                      {last ? (
                        <span style={{ color: "#8b88a0" }}>{c.label}</span>
                      ) : (
                        <button
                          className="nai-crumb"
                          onClick={() => go(c.scope)}
                          style={{
                            background: "none",
                            border: "none",
                            padding: 0,
                            fontSize: 12,
                            fontFamily: SANS,
                            color: "#b3a1ff",
                            cursor: "pointer",
                          }}
                        >
                          {c.label}
                        </button>
                      )}
                    </span>
                  );
                })}
              </div>
            )}
            <div
              style={{ fontFamily: SERIF, fontSize: 26, color: "#efecf9" }}
            >
              {view.scopeTitle}
            </div>
            <div style={{ fontSize: 12.5, color: "#6c6987", marginTop: 2 }}>
              {busy > 0
                ? `Uploading ${busy} image${busy === 1 ? "" : "s"}…`
                : view.scopeSub}
            </div>
          </div>
          {error && (
            <div
              style={{
                maxWidth: 340,
                fontSize: 12,
                color: "#e07a8b",
                background: "#2a1620",
                border: "1px solid #3a2030",
                borderRadius: 8,
                padding: "8px 12px",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
              title={error}
            >
              {error}
            </div>
          )}
          {items.length > 0 && (
            <button
              className="nai-btn"
              onClick={() =>
                selectMode ? exitSelectMode() : setSelectMode(true)
              }
              style={{
                background: selectMode ? "#1e1a33" : "#181824",
                border: "1px solid " + (selectMode ? "#3a3560" : "#26263a"),
                color: selectMode ? "#b3a1ff" : "#cfcbe4",
                borderRadius: 9,
                padding: "10px 16px",
                fontSize: 13.5,
                fontFamily: SANS,
                cursor: "pointer",
              }}
            >
              {selectMode ? "Done" : "Select"}
            </button>
          )}
          <button
            className="nai-add"
            onClick={() => setAddModal(true)}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              background: "#6c5ce7",
              color: "#fff",
              border: "none",
              borderRadius: 9,
              padding: "10px 18px",
              fontSize: 13.5,
              fontWeight: 500,
              fontFamily: SANS,
              cursor: "pointer",
            }}
          >
            <span style={{ fontSize: 16, lineHeight: 1 }}>＋</span> Add images
          </button>
        </header>

        <div
          style={{
            flex: 1,
            overflowY: "auto",
            padding: "24px 28px 60px",
          }}
        >
          {view.isEmpty && (
            <div
              style={{
                height: "70%",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                gap: 14,
                border: "1.5px dashed #2b2b40",
                borderRadius: 16,
                marginTop: 12,
                animation: "fadeUp .4s ease both",
              }}
            >
              <div
                style={{
                  fontSize: 40,
                  opacity: 0.5,
                  animation: "float 4s ease-in-out infinite",
                }}
              >
                ⬡
              </div>
              <div
                style={{ fontFamily: SERIF, fontSize: 22, color: "#cfcbe4" }}
              >
                {view.emptyTitle}
              </div>
              <div
                style={{
                  fontSize: 13,
                  color: "#6c6987",
                  maxWidth: 340,
                  textAlign: "center",
                  lineHeight: 1.5,
                }}
              >
                {view.emptyBody}
              </div>
            </div>
          )}

          {view.groups.map((grp) => (
            <section
              key={grp.key}
              style={{ marginBottom: 34, animation: "fadeUp .3s ease both" }}
            >
              <div
                onClick={grp.onSelect}
                style={{
                  display: "flex",
                  alignItems: "baseline",
                  gap: 12,
                  marginBottom: 14,
                  cursor: "pointer",
                  width: "fit-content",
                }}
              >
                <h2
                  className="nai-h2"
                  style={{
                    fontFamily: SERIF,
                    fontSize: 20,
                    fontWeight: 400,
                    color: "#dcd8ee",
                    margin: 0,
                  }}
                >
                  {grp.label}
                </h2>
                <span
                  style={{
                    fontSize: 11.5,
                    color: "#5d5a75",
                    fontFamily: MONO,
                  }}
                >
                  {grp.countLabel}
                </span>
              </div>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: `repeat(${view.gridCols}, 1fr)`,
                  gap: 14,
                }}
              >
                {grp.images.map((img) => {
                  const selected = selectMode && selectedIds.has(img.id);
                  return (
                  <figure
                    key={img.id}
                    className={img.pending ? undefined : "nai-fig"}
                    onClick={
                      img.pending
                        ? undefined
                        : selectMode
                          ? () => toggleSelect(img.id)
                          : img.onOpen
                    }
                    style={{
                      margin: 0,
                      position: "relative",
                      borderRadius: 12,
                      overflow: "hidden",
                      background: "#16161f",
                      border:
                        "1px solid " + (selected ? "#6c5ce7" : "#1f1f2e"),
                      boxShadow: selected
                        ? "0 0 0 2px rgba(108,92,231,.55)"
                        : undefined,
                      cursor: img.pending ? "default" : "pointer",
                      aspectRatio: "3 / 4",
                    }}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={img.url}
                      alt={img.name}
                      loading="lazy"
                      style={{
                        width: "100%",
                        height: "100%",
                        objectFit: "cover",
                        display: "block",
                        opacity: img.pending ? 0.55 : 1,
                        transition: "opacity .3s ease",
                      }}
                    />
                    {img.pending && (
                      <div
                        style={{
                          position: "absolute",
                          inset: 0,
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          background: "rgba(13,13,21,.35)",
                        }}
                      >
                        <span className="nai-spinner" aria-label="Uploading" />
                      </div>
                    )}
                    {selectMode && !img.pending && (
                      <div
                        style={{
                          position: "absolute",
                          top: 8,
                          left: 8,
                          width: 24,
                          height: 24,
                          borderRadius: "50%",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          fontSize: 14,
                          lineHeight: 1,
                          color: "#fff",
                          background: selected
                            ? "#6c5ce7"
                            : "rgba(13,13,21,.6)",
                          border:
                            "1.5px solid " +
                            (selected ? "#6c5ce7" : "rgba(255,255,255,.6)"),
                          boxShadow: "0 1px 4px rgba(0,0,0,.5)",
                        }}
                      >
                        {selected ? "✓" : ""}
                      </div>
                    )}
                    {img.showAvatar && !selectMode && (
                      <div
                        title={"Uploaded by " + img.uploader}
                        style={{
                          position: "absolute",
                          top: 8,
                          left: 8,
                          filter: "drop-shadow(0 1px 3px rgba(0,0,0,.6))",
                        }}
                      >
                        <Avatar
                          name={img.uploader}
                          url={img.uploaderAvatar}
                          size={22}
                        />
                      </div>
                    )}
                    {img.fav && !img.pending && (
                      <span
                        style={{
                          position: "absolute",
                          top: 8,
                          right: 8,
                          color: "#ffd166",
                          fontSize: 15,
                          textShadow: "0 1px 4px rgba(0,0,0,.7)",
                        }}
                      >
                        ★
                      </span>
                    )}
                    {view.showPrompts && !img.pending && (
                      <figcaption
                        style={{
                          position: "absolute",
                          left: 0,
                          right: 0,
                          bottom: 0,
                          padding: "20px 10px 8px",
                          fontSize: 11,
                          color: "#dcd8ee",
                          background:
                            "linear-gradient(transparent, rgba(10,10,18,.9))",
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {img.promptShort}
                      </figcaption>
                    )}
                  </figure>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      </main>

      {/* Selection action bar */}
      {selectMode && (
        <div
          style={{
            position: "fixed",
            left: 0,
            right: 0,
            bottom: 0,
            display: "flex",
            justifyContent: "center",
            padding: "0 24px 24px",
            zIndex: 66,
            pointerEvents: "none",
          }}
        >
          <div
            style={{
              pointerEvents: "auto",
              display: "flex",
              alignItems: "center",
              gap: 10,
              flexWrap: "wrap",
              justifyContent: "center",
              maxWidth: "100%",
              background: "rgba(17, 17, 25, 0.92)",
              border: "1px solid #26263a",
              borderRadius: 14,
              padding: "12px 16px",
              boxShadow: "0 14px 40px rgba(0,0,0,.5)",
              backdropFilter: "blur(14px) saturate(125%)",
              WebkitBackdropFilter: "blur(14px) saturate(125%)",
              animation: "fadeUp .2s ease both",
            }}
          >
            {bulkConfirmDelete ? (
              <>
                <span
                  style={{
                    fontSize: 13,
                    color: "#e6b7c2",
                    fontFamily: SANS,
                  }}
                >
                  Delete {selectedOwnedCount} image
                  {selectedOwnedCount === 1 ? "" : "s"} permanently?
                </span>
                <button
                  className="nai-btn"
                  onClick={() => setBulkConfirmDelete(false)}
                  disabled={bulkDeleting}
                  style={{
                    background: "#181824",
                    border: "1px solid #26263a",
                    color: "#cfcbe4",
                    borderRadius: 8,
                    padding: "8px 14px",
                    fontSize: 13,
                    fontFamily: SANS,
                    cursor: bulkDeleting ? "default" : "pointer",
                    opacity: bulkDeleting ? 0.6 : 1,
                  }}
                >
                  Cancel
                </button>
                <button
                  onClick={bulkDelete}
                  disabled={bulkDeleting}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    background: "#7a2438",
                    border: "1px solid #7a2438",
                    color: "#fff",
                    borderRadius: 8,
                    padding: "8px 16px",
                    fontSize: 13,
                    fontWeight: 500,
                    fontFamily: SANS,
                    cursor: bulkDeleting ? "default" : "pointer",
                  }}
                >
                  {bulkDeleting ? (
                    <>
                      <span className="nai-spinner-sm" /> Deleting…
                    </>
                  ) : (
                    "Delete"
                  )}
                </button>
              </>
            ) : (
              <>
                <span
                  style={{
                    fontSize: 13,
                    color: "#e9e7f2",
                    fontFamily: SANS,
                    minWidth: 78,
                  }}
                >
                  {selectedCount} selected
                </span>
                <button
                  className="nai-btn"
                  onClick={selectAllVisible}
                  style={{
                    background: "#181824",
                    border: "1px solid #26263a",
                    color: "#cfcbe4",
                    borderRadius: 8,
                    padding: "8px 12px",
                    fontSize: 12.5,
                    fontFamily: SANS,
                    cursor: "pointer",
                  }}
                >
                  Select all
                </button>
                <button
                  className="nai-btn"
                  onClick={() => setSelectedIds(new Set())}
                  disabled={selectedCount === 0}
                  style={{
                    background: "#181824",
                    border: "1px solid #26263a",
                    color: selectedCount === 0 ? "#5d5a75" : "#cfcbe4",
                    borderRadius: 8,
                    padding: "8px 12px",
                    fontSize: 12.5,
                    fontFamily: SANS,
                    cursor: selectedCount === 0 ? "default" : "pointer",
                  }}
                >
                  Clear
                </button>
                <div
                  style={{
                    width: 1,
                    height: 22,
                    background: "#26263a",
                    margin: "0 2px",
                  }}
                />
                <button
                  onClick={bulkDownload}
                  disabled={selectedCount === 0 || bulkDownloading}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    background:
                      selectedCount === 0 ? "#181824" : "#6c5ce7",
                    border:
                      "1px solid " +
                      (selectedCount === 0 ? "#26263a" : "#6c5ce7"),
                    color: selectedCount === 0 ? "#5d5a75" : "#fff",
                    borderRadius: 8,
                    padding: "8px 16px",
                    fontSize: 13,
                    fontWeight: 500,
                    fontFamily: SANS,
                    cursor:
                      selectedCount === 0 || bulkDownloading
                        ? "default"
                        : "pointer",
                  }}
                >
                  {bulkDownloading ? (
                    <>
                      <span className="nai-spinner-sm" /> Downloading…
                    </>
                  ) : (
                    "Download"
                  )}
                </button>
                <button
                  className="nai-del"
                  onClick={() => setBulkConfirmDelete(true)}
                  disabled={selectedOwnedCount === 0}
                  title={
                    selectedOwnedCount === 0
                      ? "You can only delete images you uploaded"
                      : undefined
                  }
                  style={{
                    background: "#181824",
                    border: "1px solid #3a2030",
                    color: selectedOwnedCount === 0 ? "#5d5a75" : "#e07a8b",
                    borderRadius: 8,
                    padding: "8px 16px",
                    fontSize: 13,
                    fontFamily: SANS,
                    cursor:
                      selectedOwnedCount === 0 ? "default" : "pointer",
                  }}
                >
                  {selectedOwnedCount > 0 &&
                  selectedOwnedCount !== selectedCount
                    ? `Delete (${selectedOwnedCount})`
                    : "Delete"}
                </button>
                <button
                  className="nai-btn"
                  onClick={exitSelectMode}
                  style={{
                    background: "#181824",
                    border: "1px solid #26263a",
                    color: "#8b88a0",
                    borderRadius: 8,
                    padding: "8px 12px",
                    fontSize: 12.5,
                    fontFamily: SANS,
                    cursor: "pointer",
                  }}
                >
                  Cancel
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Add images modal */}
      {addModal && (
        <div
          onClick={() => setAddModal(false)}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(8,8,14,.72)",
            zIndex: 65,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 24,
            backdropFilter: "blur(4px)",
            animation: "overlayIn .18s ease both",
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%",
              maxWidth: 460,
              background: "#111119",
              border: "1px solid #1f1f2e",
              borderRadius: 16,
              padding: 24,
              animation: "modalIn .22s cubic-bezier(.2,.7,.3,1) both",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                marginBottom: 16,
              }}
            >
              <div
                style={{ fontFamily: SERIF, fontSize: 24, color: "#efecf9" }}
              >
                Add images
              </div>
              <button
                onClick={() => setAddModal(false)}
                aria-label="Close"
                className="nai-btn"
                style={{
                  background: "#181824",
                  border: "1px solid #26263a",
                  color: "#8b88a0",
                  borderRadius: 8,
                  width: 30,
                  height: 30,
                  fontSize: 15,
                  lineHeight: 1,
                  cursor: "pointer",
                }}
              >
                ✕
              </button>
            </div>

            <label
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
              onDrop={onModalDrop}
              className="nai-dropzone"
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                gap: 12,
                textAlign: "center",
                border: "1.5px dashed #2b2b40",
                borderRadius: 14,
                padding: "44px 24px",
                cursor: "pointer",
              }}
            >
              <div style={{ fontSize: 34, opacity: 0.6 }}>⬡</div>
              <div
                style={{ fontFamily: SERIF, fontSize: 19, color: "#dcd8ee" }}
              >
                Drop images here
              </div>
              <div
                style={{
                  fontSize: 12.5,
                  color: "#6c6987",
                  lineHeight: 1.5,
                  maxWidth: 300,
                }}
              >
                or click to browse. Prompts are read automatically from PNG
                metadata.
              </div>
              <span
                style={{
                  marginTop: 4,
                  background: "#6c5ce7",
                  color: "#fff",
                  borderRadius: 9,
                  padding: "9px 18px",
                  fontSize: 13,
                  fontWeight: 500,
                }}
              >
                Choose files
              </span>
              <input
                type="file"
                accept="image/*"
                multiple
                onChange={onFileInput}
                style={{ display: "none" }}
              />
            </label>
          </div>
        </div>
      )}

      {/* Drop overlay */}
      {view.dragging && !addModal && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(13,13,21,.85)",
            zIndex: 60,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            backdropFilter: "blur(3px)",
          }}
        >
          <div
            style={{
              border: "2px dashed #6c5ce7",
              borderRadius: 20,
              padding: "60px 90px",
              textAlign: "center",
              animation: "pulseGlow 1.6s ease infinite",
            }}
          >
            <div style={{ fontFamily: SERIF, fontSize: 30, color: "#efecf9" }}>
              Drop to save
            </div>
            <div style={{ fontSize: 13, color: "#8b88a0", marginTop: 8 }}>
              Images are filed under today&apos;s date
            </div>
          </div>
        </div>
      )}

      {/* Lightbox */}
      {view.lightbox && view.lb && (
        <div
          onClick={() => setLightboxId(null)}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(8,8,14,.92)",
            zIndex: 70,
            display: "flex",
            backdropFilter: "blur(4px)",
          }}
        >
          <div
            style={{
              flex: 1,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: 30,
              minWidth: 0,
            }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={view.lb.url}
              alt={view.lb.name}
              onClick={(e) => e.stopPropagation()}
              style={{
                maxWidth: "100%",
                maxHeight: "100%",
                borderRadius: 10,
                boxShadow: "0 12px 60px rgba(0,0,0,.6)",
              }}
            />
          </div>
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: 320,
              flexShrink: 0,
              background: "#111119",
              borderLeft: "1px solid #1f1f2e",
              padding: 24,
              display: "flex",
              flexDirection: "column",
              gap: 16,
              overflowY: "auto",
            }}
          >
            <div>
              <div
                style={{
                  fontSize: 11,
                  color: "#5d5a75",
                  textTransform: "uppercase",
                  letterSpacing: 1,
                }}
              >
                Saved
              </div>
              <div
                style={{
                  fontFamily: SERIF,
                  fontSize: 19,
                  color: "#efecf9",
                  marginTop: 4,
                }}
              >
                {view.lb.dateLabel}
              </div>
              <div style={{ fontSize: 12, color: "#6c6987", marginTop: 2 }}>
                {view.lb.timeLabel}
              </div>
            </div>
            <div>
              <div
                style={{
                  fontSize: 11,
                  color: "#5d5a75",
                  textTransform: "uppercase",
                  letterSpacing: 1,
                  marginBottom: 8,
                }}
              >
                Uploaded by
              </div>
              <div
                style={{ display: "flex", alignItems: "center", gap: 10 }}
              >
                <Avatar
                  name={view.lb.uploader}
                  url={view.lb.uploaderAvatar}
                  size={30}
                />
                <div
                  style={{
                    fontSize: 14,
                    color: "#e9e7f2",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {view.lb.uploader}
                </div>
              </div>
            </div>
            <div>
              <div
                style={{
                  fontSize: 11,
                  color: "#5d5a75",
                  textTransform: "uppercase",
                  letterSpacing: 1,
                  marginBottom: 6,
                }}
              >
                Prompt
              </div>
              <div
                style={{
                  background: "#181824",
                  border: "1px solid #26263a",
                  borderRadius: 8,
                  padding: 12,
                  maxHeight: 260,
                  overflowY: "auto",
                }}
              >
                {view.lb.promptSegments.map((seg, i) => (
                  <div
                    key={i}
                    style={
                      i > 0
                        ? {
                            marginTop: 12,
                            paddingTop: 12,
                            borderTop: "1px solid #26263a",
                          }
                        : undefined
                    }
                  >
                    {seg.label && (
                      <div
                        style={{
                          fontFamily: SANS,
                          fontSize: 10,
                          fontWeight: 500,
                          textTransform: "uppercase",
                          letterSpacing: 1,
                          color: "#b3a1ff",
                          marginBottom: 5,
                        }}
                      >
                        {seg.label}
                      </div>
                    )}
                    <div
                      style={{
                        fontFamily: MONO,
                        fontSize: 12,
                        lineHeight: 1.6,
                        color: "#c9c5de",
                        whiteSpace: "pre-wrap",
                        wordBreak: "break-word",
                      }}
                    >
                      {seg.text}
                    </div>
                  </div>
                ))}
              </div>
            </div>
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 8,
                marginTop: "auto",
              }}
            >
              {view.lb.owned && (
                <button
                  className="nai-btn"
                  onClick={lbToggleFav}
                  style={{
                    background: "#181824",
                    border: "1px solid #26263a",
                    color: view.lb.favColor,
                    borderRadius: 8,
                    padding: 10,
                    fontSize: 13,
                    fontFamily: SANS,
                    cursor: "pointer",
                  }}
                >
                  {view.lb.favLabel}
                </button>
              )}
              <button
                className="nai-btn"
                onClick={lbDownload}
                style={{
                  background: "#181824",
                  border: "1px solid #26263a",
                  color: "#cfcbe4",
                  borderRadius: 8,
                  padding: 10,
                  fontSize: 13,
                  fontFamily: SANS,
                  cursor: "pointer",
                }}
              >
                Download
              </button>
              {view.lb.owned &&
                (confirmDelete ? (
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                    background: "#1a0f16",
                    border: "1px solid #3a2030",
                    borderRadius: 10,
                    padding: 12,
                    animation: "modalIn .18s ease both",
                  }}
                >
                  <div
                    style={{
                      fontSize: 12.5,
                      color: "#e6b7c2",
                      textAlign: "center",
                      lineHeight: 1.4,
                    }}
                  >
                    Delete this image permanently?
                  </div>
                  <div style={{ display: "flex", gap: 8 }}>
                    <button
                      className="nai-btn"
                      onClick={() => setConfirmDelete(false)}
                      disabled={deleting}
                      style={{
                        flex: 1,
                        background: "#181824",
                        border: "1px solid #26263a",
                        color: "#cfcbe4",
                        borderRadius: 8,
                        padding: 10,
                        fontSize: 13,
                        fontFamily: SANS,
                        cursor: deleting ? "default" : "pointer",
                        opacity: deleting ? 0.6 : 1,
                      }}
                    >
                      Cancel
                    </button>
                    <button
                      onClick={lbConfirmDelete}
                      disabled={deleting}
                      style={{
                        flex: 1,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: 8,
                        background: "#7a2438",
                        border: "1px solid #7a2438",
                        color: "#fff",
                        borderRadius: 8,
                        padding: 10,
                        fontSize: 13,
                        fontWeight: 500,
                        fontFamily: SANS,
                        cursor: deleting ? "default" : "pointer",
                      }}
                    >
                      {deleting ? (
                        <>
                          <span className="nai-spinner-sm" /> Deleting…
                        </>
                      ) : (
                        "Delete"
                      )}
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  className="nai-del"
                  onClick={() => setConfirmDelete(true)}
                  style={{
                    background: "#181824",
                    border: "1px solid #3a2030",
                    color: "#e07a8b",
                    borderRadius: 8,
                    padding: 10,
                    fontSize: 13,
                    fontFamily: SANS,
                    cursor: "pointer",
                  }}
                >
                  Delete
                </button>
                ))}
            </div>
            <div
              style={{ fontSize: 11, color: "#4f4c66", textAlign: "center" }}
            >
              ← → to navigate · Esc to close
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
