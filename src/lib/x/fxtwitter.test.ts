import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchThreadViaFxTwitter,
  fetchTweetViaFxTwitter,
  fetchXArticleViaFxTwitter,
} from "./fxtwitter";

function mockJsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: async () => body,
  } as Response;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("fetchTweetViaFxTwitter", () => {
  it("returns normalized tweet with X Article body from fxtwitter v1", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      mockJsonResponse({
        tweet: {
          id: "2128140018057445488",
          url: "https://x.com/kalipusitkk/status/2128140018057445488",
          text: "テスト投稿",
          created_at: "Wed Dec 02 14:51:33 +0000 2026",
          author: {
            name: "0x保安Jun",
            screen_name: "kalipusitkk",
            avatar_url: "https://pbs.twimg.com/avatar.jpg",
          },
          media: {
            photos: [{ url: "https://pbs.twimg.com/photo.jpg", altText: "img" }],
          },
          article: {
            title: "長文記事タイトル",
            content: {
              blocks: [{ text: "第一段落" }, { text: "" }, { text: "第二段落" }],
            },
          },
        },
      })
    );

    const result = await fetchTweetViaFxTwitter("2128140018057445488", "@kalipusitkk");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://api.fxtwitter.com/kalipusitkk/status/2128140018057445488"
    );
    expect(result?.source).toBe("fxtwitter");
    expect(result?.authorUsername).toBe("kalipusitkk");
    expect(result?.media).toEqual([
      {
        type: "photo",
        url: "https://pbs.twimg.com/photo.jpg",
        previewUrl: "https://pbs.twimg.com/photo.jpg",
        altText: "img",
      },
    ]);
    expect(result?.article).toEqual({
      title: "長文記事タイトル",
      body: "第一段落\n\n第二段落",
    });
  });

  it("handles vxtwitter fallback including media-only empty text and vxtwitter fields", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(mockJsonResponse({}, false, 503))
      .mockResolvedValueOnce(
        mockJsonResponse({
          tweetID: "1234567890",
          tweetURL: "https://x.com/bob/status/1234567890",
          text: "",
          date: "Tue Dec 15 18:13:00 +0000 2026",
          user_name: "Bob",
          user_screen_name: "bob",
          media_extended: [
            { type: "image", url: "https://pbs.twimg.com/media.jpg" },
          ],
        })
      );

    const result = await fetchTweetViaFxTwitter("1234567890", "invalid/handle!");
    expect(result?.source).toBe("vxtwitter");
    expect(result?.id).toBe("1234567890");
    expect(result?.text).toBe("");
    expect(result?.createdAt).toBe("2026-12-15T18:13:00.000Z");
    expect(result?.media).toHaveLength(1);
    expect(result?.media[0].type).toBe("photo");
  });

  it("falls back to syndication when fxtwitter and vxtwitter fail", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(mockJsonResponse({}, false, 503))
      .mockResolvedValueOnce(mockJsonResponse({}, false, 500))
      .mockResolvedValueOnce(
        mockJsonResponse({
          __typename: "Tweet",
          id_str: "1234567890",
          full_text: "from syndication",
          created_at: "2026-12-01T00:00:00.000Z",
          user: { name: "Alice", screen_name: "alice" },
        })
      );

    const result = await fetchTweetViaFxTwitter("1234567890");
    expect(result?.source).toBe("syndication");
    expect(result?.text).toBe("from syndication");
    expect(result?.authorUsername).toBe("alice");
  });

  it("strips non-http(s) URLs from third-party responses", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      mockJsonResponse({
        tweet: {
          id: "1234567890",
          url: "javascript:alert(1)",
          text: "xss attempt",
          author: {
            name: "Eve",
            screen_name: "eve",
            avatar_url: "data:text/html,evil",
          },
          media: {
            photos: [{ url: "javascript:alert(2)" }],
          },
        },
      })
    );

    const result = await fetchTweetViaFxTwitter("1234567890");
    expect(result?.sourceUrl).toBe("https://x.com/eve/status/1234567890");
    expect(result?.authorAvatarUrl).toBeNull();
    expect(result?.media).toEqual([]);
  });

  it("rejects invalid tweet ids without calling fetch", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const result = await fetchTweetViaFxTwitter("../admin");
    expect(result).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("fetchXArticleViaFxTwitter", () => {
  it("calls only fxtwitter v1 and does not fall back to other mirrors", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(mockJsonResponse({}, false, 404));

    const result = await fetchXArticleViaFxTwitter("1234567890");
    expect(result).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("fetchThreadViaFxTwitter", () => {
  it("returns thread posts sorted chronologically and drops items without id", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      mockJsonResponse({
        thread: [
          {
            id: "100002",
            text: "2nd post",
            created_at: "Tue Dec 15 18:14:00 +0000 2026",
            author: { name: "OpenAI", screen_name: "OpenAI" },
          },
          {
            text: "corrupted item without id",
          },
          {
            id: "100001",
            text: "1st post",
            created_at: "Tue Dec 15 18:13:00 +0000 2026",
            author: { name: "OpenAI", screen_name: "OpenAI" },
          },
        ],
      })
    );

    const thread = await fetchThreadViaFxTwitter("100001");
    expect(thread).toHaveLength(2);
    expect(thread?.[0].id).toBe("100001");
    expect(thread?.[1].id).toBe("100002");
  });

  it("returns null on invalid id, empty thread, or network failure", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    expect(await fetchThreadViaFxTwitter("not-an-id")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(mockJsonResponse({ thread: [] }));
    expect(await fetchThreadViaFxTwitter("100001")).toBeNull();

    fetchMock.mockRejectedValueOnce(new Error("timeout"));
    expect(await fetchThreadViaFxTwitter("100001")).toBeNull();
  });
});
