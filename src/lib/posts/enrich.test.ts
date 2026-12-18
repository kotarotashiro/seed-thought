import { beforeEach, describe, expect, it, vi } from "vitest";

const findManyMock = vi.fn();
const updateMock = vi.fn();
const fetchXArticleMock = vi.fn();

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    post: {
      findMany: (...args: unknown[]) => findManyMock(...args),
      findUnique: vi.fn(),
      update: (...args: unknown[]) => updateMock(...args),
    },
  },
}));

vi.mock("@/lib/fetchArticle", () => ({
  fetchArticlePreview: vi.fn(),
}));

vi.mock("@/lib/x/fxtwitter", () => ({
  fetchXArticleViaFxTwitter: (...args: unknown[]) => fetchXArticleMock(...args),
}));

import { enrichPendingPosts } from "./enrich";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("enrichPendingPosts (X Article auto-fetch)", () => {
  it("resolves x_article_pending when FxEmbed returns a full article body", async () => {
    findManyMock
      .mockResolvedValueOnce([]) // pending/failed URL posts
      .mockResolvedValueOnce([
        { id: "post-1", sourcePostId: "2128140018057445488", authorUsername: "alice" },
      ]);
    fetchXArticleMock.mockResolvedValueOnce({
      title: "テスト記事",
      body: "これは30文字以上の十分な長さがあるX Articleの本文コンテンツです。",
    });

    const result = await enrichPendingPosts(5);
    expect(result.processedCount).toBe(1);
    expect(updateMock).toHaveBeenCalledWith({
      where: { id: "post-1" },
      data: {
        text: "テスト記事\n\nこれは30文字以上の十分な長さがあるX Articleの本文コンテンツです。",
        enrichmentStatus: "done",
      },
    });
  });

  it("keeps x_article_pending and bumps updatedAt when article body is unavailable or too short", async () => {
    findManyMock
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: "post-2", sourcePostId: "2128140018057445488", authorUsername: "alice" },
      ]);
    fetchXArticleMock.mockResolvedValueOnce({ title: "短い", body: "短すぎる" });

    const result = await enrichPendingPosts(5);
    expect(result.processedCount).toBe(0);
    expect(updateMock).toHaveBeenCalledWith({
      where: { id: "post-2" },
      data: { updatedAt: expect.any(Date) },
    });
  });
});
