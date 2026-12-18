import { prisma } from "@/lib/db/prisma";
import { fetchArticlePreview } from "@/lib/fetchArticle";
import { parseArticleContent } from "./articleContent";
import { X_ARTICLE_RE } from "@/lib/x/article";
import { fetchXArticleViaFxTwitter } from "@/lib/x/fxtwitter";

const URL_ONLY_RE = /^https?:\/\/\S+$/;

// Returns true if this post has a fetchable external URL (not X Article, not already enriched).
function needsEnrichment(post: {
  urlCardJson: string | null;
  text: string;
  enrichmentStatus: string;
}): boolean {
  if (post.enrichmentStatus === "done" || post.enrichmentStatus === "processing" || post.enrichmentStatus === "x_article_pending") return false;

  const card = parseArticleContent(post.urlCardJson);
  if (card.pastedContent) return false; // already has content
  if (card.isXArticle) return false;    // X Articles can't be fetched via API

  const hasUrlCard = Boolean(card.expandedUrl);
  const textIsUrl = URL_ONLY_RE.test(post.text.trim());
  return hasUrlCard || textIsUrl;
}

async function enrichOne(postId: string): Promise<void> {
  const post = await prisma.post.findUnique({
    where: { id: postId },
    select: { id: true, urlCardJson: true, text: true, enrichmentStatus: true },
  });
  if (!post || !needsEnrichment(post)) return;

  await prisma.post.update({
    where: { id: postId },
    data: { enrichmentStatus: "processing" },
  });

  const card = parseArticleContent(post.urlCardJson);
  const url = card.expandedUrl ?? (URL_ONLY_RE.test(post.text.trim()) ? post.text.trim() : null);
  if (!url || X_ARTICLE_RE.test(url)) {
    await prisma.post.update({ where: { id: postId }, data: { enrichmentStatus: "done" } });
    return;
  }

  try {
    const preview = await fetchArticlePreview(url);

    if (preview.title || preview.description) {
      let existingRaw: Record<string, unknown> = {};
      try {
        const parsed = post.urlCardJson ? JSON.parse(post.urlCardJson) : {};
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) existingRaw = parsed as Record<string, unknown>;
      } catch {
        existingRaw = {};
      }
      const updated = JSON.stringify({
        ...existingRaw,
        expandedUrl: card.expandedUrl ?? url,
        title: preview.title ?? card.title,
        description: preview.description ?? card.description,
        imageUrl: preview.imageUrl ?? card.imageUrl,
        contentQuality: preview.quality,
        pastedByUser: false,
      });
      await prisma.post.update({
        where: { id: postId },
        data: { urlCardJson: updated, enrichmentStatus: "done" },
      });
    } else {
      await prisma.post.update({ where: { id: postId }, data: { enrichmentStatus: "done" } });
    }
  } catch {
    await prisma.post.update({ where: { id: postId }, data: { enrichmentStatus: "failed" } });
  }
}

/**
 * Attempt to automatically fetch an X Article body via FxEmbed v1 API.
 * Keeps status as "x_article_pending" on failure (and bumps updatedAt so failed items rotate
 * to the back of the queue instead of blocking older pending articles).
 */
async function enrichXArticle(post: {
  id: string;
  sourcePostId: string | null;
  authorUsername: string | null;
}): Promise<boolean> {
  if (!post.sourcePostId) return false;
  try {
    const article = await fetchXArticleViaFxTwitter(post.sourcePostId, post.authorUsername);
    const body = article?.body?.trim();
    if (!body || body.length < 30) {
      await prisma.post.update({
        where: { id: post.id },
        data: { updatedAt: new Date() },
      });
      return false;
    }

    const title = article?.title?.trim();
    const newText = title ? `${title}\n\n${body}` : body;

    await prisma.post.update({
      where: { id: post.id },
      data: { text: newText, enrichmentStatus: "done" },
    });
    return true;
  } catch (error) {
    console.warn("[enrich] X Article auto-fetch failed:", error);
    return false;
  }
}

// Process a batch of pending/failed posts (and x_article_pending via FxEmbed). Called from cron or after().
export async function enrichPendingPosts(limit = 10): Promise<{ processedCount: number }> {
  const posts = await prisma.post.findMany({
    where: { enrichmentStatus: { in: ["pending", "failed"] } },
    select: { id: true, urlCardJson: true, text: true, enrichmentStatus: true },
    orderBy: { createdAt: "desc" },
    take: limit,
  });

  const toProcess = posts.filter(needsEnrichment);
  for (const post of toProcess) {
    await enrichOne(post.id);
  }

  let articleResolvedCount = 0;
  const pendingArticles = await prisma.post.findMany({
    where: { enrichmentStatus: "x_article_pending", sourcePostId: { not: null } },
    select: { id: true, sourcePostId: true, authorUsername: true },
    orderBy: { updatedAt: "asc" },
    take: limit,
  });
  for (const post of pendingArticles) {
    if (await enrichXArticle(post)) {
      articleResolvedCount++;
    }
  }

  return { processedCount: toProcess.length + articleResolvedCount };
}

// Mark a newly-created post for enrichment if it has a fetchable URL.
export function markForEnrichment(post: {
  id: string;
  urlCardJson: string | null;
  text: string;
  enrichmentStatus: string;
}): boolean {
  return needsEnrichment(post);
}
