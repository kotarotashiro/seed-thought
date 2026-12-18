// Free public mirror API client (FxEmbed / fxtwitter -> vxtwitter -> syndication)
// Used as a zero-cost, no-login fallback/enhancer alongside the official X API v2.

import type { XTweetMedia, XTweetWithAuthor } from "./client";

const FXTWITTER_V1 = "https://api.fxtwitter.com";
const FXTWITTER_V2 = "https://api.fxtwitter.com/2";
const VXTWITTER_API = "https://api.vxtwitter.com";
const SYNDICATION_API = "https://cdn.syndication.twimg.com/tweet-result";
const DEFAULT_TIMEOUT_MS = 10_000;
const USER_AGENT = "curl/8.0";

const TWEET_ID_RE = /^\d{5,25}$/;
const HANDLE_RE = /^[A-Za-z0-9_]{1,20}$/;

export interface FxArticleContent {
  title: string | null;
  body: string;
}

export interface FxTweetDetail extends XTweetWithAuthor {
  source: "fxtwitter" | "vxtwitter" | "syndication";
  article: FxArticleContent | null;
}

interface RawAuthor {
  name?: string;
  screen_name?: string;
  avatar_url?: string;
  profile_image_url_https?: string;
}

interface RawMediaItem {
  type?: string;
  url?: string;
  thumbnail_url?: string;
  altText?: string;
}

interface RawArticle {
  title?: string;
  content?: {
    blocks?: Array<{ text?: string }>;
  };
}

interface RawTweet {
  id?: string;
  id_str?: string;
  tweetID?: string;
  url?: string;
  tweetURL?: string;
  text?: string;
  full_text?: string;
  created_at?: string;
  date?: string;
  author?: RawAuthor;
  user?: RawAuthor;
  user_name?: string;
  user_screen_name?: string;
  user_profile_image_url?: string;
  media?: {
    all?: RawMediaItem[];
    photos?: RawMediaItem[];
    videos?: RawMediaItem[];
  };
  media_extended?: RawMediaItem[];
  article?: RawArticle;
}

function sanitizeTweetId(tweetId: string): string | null {
  const trimmed = tweetId.trim();
  return TWEET_ID_RE.test(trimmed) ? trimmed : null;
}

function sanitizeHandle(handle?: string | null): string | null {
  if (!handle) return null;
  const cleaned = handle.trim().replace(/^@/, "");
  return HANDLE_RE.test(cleaned) ? cleaned : null;
}

function sanitizeHttpUrl(raw?: string | null): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function normalizeIsoDate(raw?: string | null): string | null {
  if (!raw) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "application/json, */*",
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function toMediaEntry(item: RawMediaItem, fallbackType: XTweetMedia["type"]): XTweetMedia | null {
  const url = sanitizeHttpUrl(item.url ?? item.thumbnail_url);
  const previewUrl = sanitizeHttpUrl(item.thumbnail_url ?? item.url);
  if (!url && !previewUrl) return null;
  const type: XTweetMedia["type"] =
    item.type === "video"
      ? "video"
      : item.type === "gif" || item.type === "animated_gif"
        ? "animated_gif"
        : item.type === "photo" || item.type === "image"
          ? "photo"
          : fallbackType;
  return {
    type,
    url,
    previewUrl,
    altText: item.altText ?? null,
  };
}

function extractMedia(raw: RawTweet): XTweetMedia[] {
  const items: XTweetMedia[] = [];

  if (Array.isArray(raw.media?.all) && raw.media.all.length > 0) {
    for (const m of raw.media.all) {
      const entry = toMediaEntry(m, "photo");
      if (entry) items.push(entry);
    }
    return items;
  }

  if (Array.isArray(raw.media_extended) && raw.media_extended.length > 0) {
    for (const ext of raw.media_extended) {
      const entry = toMediaEntry(ext, "photo");
      if (entry) items.push(entry);
    }
    return items;
  }

  for (const photo of raw.media?.photos ?? []) {
    const entry = toMediaEntry(photo, "photo");
    if (entry) items.push(entry);
  }
  for (const video of raw.media?.videos ?? []) {
    const entry = toMediaEntry(video, "video");
    if (entry) items.push(entry);
  }

  return items;
}

function extractArticle(article?: RawArticle | null): FxArticleContent | null {
  if (!article) return null;
  const blocks = article.content?.blocks ?? [];
  const body = blocks
    .map((b) => (b.text ?? "").trim())
    .filter((line) => line.length > 0)
    .join("\n\n")
    .trim();
  if (!body) return null;
  return {
    title: article.title?.trim() || null,
    body,
  };
}

function mapRawTweet(raw: RawTweet, fallbackId: string): XTweetWithAuthor {
  const id = raw.id || raw.id_str || raw.tweetID || fallbackId;
  const authorUsername =
    raw.author?.screen_name || raw.user?.screen_name || raw.user_screen_name || null;
  const authorName = raw.author?.name || raw.user?.name || raw.user_name || null;
  const authorAvatarUrl = sanitizeHttpUrl(
    raw.author?.avatar_url ||
      raw.user?.profile_image_url_https ||
      raw.user_profile_image_url
  );
  const safeSourceUrl =
    sanitizeHttpUrl(raw.url || raw.tweetURL) ||
    `https://x.com/${sanitizeHandle(authorUsername) || "i"}/status/${id}`;

  return {
    id,
    text: (raw.full_text || raw.text || "").trim(),
    createdAt: normalizeIsoDate(raw.created_at ?? raw.date),
    conversationId: null,
    authorName,
    authorUsername,
    authorAvatarUrl,
    sourceUrl: safeSourceUrl,
    media: extractMedia(raw),
    urlCard: null,
  };
}

/**
 * Fetch only X Article content via FxTwitter v1 (other mirrors don't return article bodies).
 */
export async function fetchXArticleViaFxTwitter(
  tweetId: string,
  handle?: string | null
): Promise<FxArticleContent | null> {
  const safeId = sanitizeTweetId(tweetId);
  if (!safeId) return null;
  const safeHandle = sanitizeHandle(handle) ?? "i";

  const fxData = await fetchJsonWithTimeout<{ tweet?: RawTweet }>(
    `${FXTWITTER_V1}/${safeHandle}/status/${safeId}`
  );
  return extractArticle(fxData?.tweet?.article);
}

/**
 * Fetch a single public X post (including X Article body if present) via free mirror APIs.
 * Tries fxtwitter (v1) -> vxtwitter -> Twitter syndication in order.
 */
export async function fetchTweetViaFxTwitter(
  tweetId: string,
  handle?: string | null
): Promise<FxTweetDetail | null> {
  const safeId = sanitizeTweetId(tweetId);
  if (!safeId) return null;
  const safeHandle = sanitizeHandle(handle) ?? "i";

  // 1. FxTwitter v1 (supports X Articles, full media, views)
  const fxData = await fetchJsonWithTimeout<{ tweet?: RawTweet }>(
    `${FXTWITTER_V1}/${safeHandle}/status/${safeId}`
  );
  if (fxData?.tweet) {
    return {
      ...mapRawTweet(fxData.tweet, safeId),
      source: "fxtwitter",
      article: extractArticle(fxData.tweet.article),
    };
  }

  // 2. VxTwitter fallback (handles media-only posts where text === "")
  const vxData = await fetchJsonWithTimeout<RawTweet & { tweet?: RawTweet }>(
    `${VXTWITTER_API}/${safeHandle}/status/${safeId}`
  );
  const vxTweet =
    vxData?.tweet ??
    (vxData && (vxData.tweetID || vxData.id || vxData.text !== undefined) ? vxData : null);
  if (vxTweet) {
    return {
      ...mapRawTweet(vxTweet, safeId),
      source: "vxtwitter",
      article: null,
    };
  }

  // 3. Twitter official syndication fallback
  const syndData = await fetchJsonWithTimeout<RawTweet & { __typename?: string }>(
    `${SYNDICATION_API}?id=${safeId}&lang=en&token=a`
  );
  if (syndData?.__typename === "Tweet") {
    return {
      ...mapRawTweet(syndData, safeId),
      source: "syndication",
      article: null,
    };
  }

  return null;
}

/**
 * Unroll an author's thread via FxTwitter v2 API.
 * Unlike X API v2 /tweets/search/recent, this works for posts older than 7 days and uses no API quota.
 * Returns null on failure or empty response so callers can fall back to X API v2.
 */
export async function fetchThreadViaFxTwitter(
  tweetId: string
): Promise<XTweetWithAuthor[] | null> {
  const safeId = sanitizeTweetId(tweetId);
  if (!safeId) return null;

  const data = await fetchJsonWithTimeout<{ thread?: RawTweet[] }>(
    `${FXTWITTER_V2}/thread/${safeId}`
  );
  if (!data || !Array.isArray(data.thread) || data.thread.length === 0) {
    return null;
  }

  const validItems = data.thread.filter((item) => Boolean(item.id || item.id_str));
  if (validItems.length === 0) return null;

  return validItems
    .map((item) => mapRawTweet(item, item.id || item.id_str || safeId))
    .sort((a, b) => {
      const aTime = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const bTime = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      return aTime - bTime;
    });
}
