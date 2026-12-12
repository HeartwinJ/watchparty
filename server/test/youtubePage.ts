// Test fake: a YouTube playlist page (https://www.youtube.com/playlist?list=ID) in the shape the server reads.

/** A lockupViewModel card, the current playlist page layout */
export const lockup = (id: string, title = `Video ${id}`, clock = "3:55") => ({
  lockupViewModel: {
    contentId: id,
    contentType: "LOCKUP_CONTENT_TYPE_VIDEO",
    contentImage: {
      thumbnailViewModel: {
        overlays: [
          {
            thumbnailBottomOverlayViewModel: {
              badges: [{ thumbnailBadgeViewModel: { text: clock } }],
            },
          },
        ],
      },
    },
    metadata: {
      lockupMetadataViewModel: {
        title: { content: title },
        metadata: {
          contentMetadataViewModel: {
            metadataRows: [{ metadataParts: [{ text: { content: "Chan" } }] }],
          },
        },
      },
    },
  },
});

/** The page's HTML around `ytInitialData`; `items` go into the main list */
export const playlistPageHtml = (title: string, items: unknown[]) =>
  `<html><script nonce="x">var ytInitialData = ${JSON.stringify({
    contents: { list: { contents: items } },
    sidebar: { contents: [lockup("sidebar0001")] },
    metadata: { playlistMetadataRenderer: { title } },
  })};</script></html>`;

/** Eleven-character video ids: vid("a") = "aaaaaaaaaaa" */
export const vid = (c: string) => c.repeat(11);
