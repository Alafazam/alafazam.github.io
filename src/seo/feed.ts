import type { ContentItem } from '../content/types';
import { DECK_LAYOUT } from '../content/types';
import { SITE_URL, absoluteUrl, blogPath } from './site';

/** Path the feed is served at. index.html advertises it with rel="alternate". */
export const FEED_PATH = '/rss.xml';

const FEED_TITLE = 'Alaf Azam Khan — Blog';
const FEED_DESCRIPTION =
  'Writing on product management, building with AI, and side projects by Alaf Azam Khan.';

const escapeXml = (s: string): string =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

/** CDATA cannot contain `]]>`; split it across two sections. */
const cdata = (s: string): string => `<![CDATA[${s.replace(/]]>/g, ']]]]><![CDATA[>')}]]>`;

/**
 * Feed readers and importers (Substack, Feedly) fetch the HTML out of context,
 * so root-relative links and images would resolve against their host.
 */
export const absolutizeUrls = (html: string): string =>
  html.replace(/\b(href|src)="\/(?!\/)/g, `$1="${SITE_URL}/`);

const rfc822 = (date: string): string => new Date(`${date}T00:00:00Z`).toUTCString();

/**
 * RSS 2.0 with the full post body in content:encoded, which is what Substack's
 * "Import posts" reads. Deck posts are hand-written slide HTML that only makes
 * sense inside DeckContent, so they carry a link to the post instead.
 */
export function buildRssFeed(posts: ContentItem[]): string {
  const dated = posts.filter((p) => p.frontmatter.date);
  const items = dated.map((post) => {
    const url = absoluteUrl(blogPath(post.slug));
    const { title = post.slug, description = post.excerpt, date, tags = [], layout } =
      post.frontmatter;
    const body =
      layout === DECK_LAYOUT
        ? `<p>${escapeXml(description)}</p><p>This post is a slide deck. <a href="${url}">View it on alafazam.com</a>.</p>`
        : absolutizeUrls(post.html);
    return [
      '    <item>',
      `      <title>${escapeXml(title)}</title>`,
      `      <link>${url}</link>`,
      `      <guid isPermaLink="true">${url}</guid>`,
      `      <pubDate>${rfc822(date!)}</pubDate>`,
      `      <description>${escapeXml(description)}</description>`,
      ...tags.map((t) => `      <category>${escapeXml(t)}</category>`),
      `      <content:encoded>${cdata(body)}</content:encoded>`,
      '    </item>',
    ].join('\n');
  });

  const lastBuild = dated[0]?.frontmatter.date;
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(FEED_TITLE)}</title>
    <link>${absoluteUrl('/blog')}</link>
    <atom:link href="${SITE_URL}${FEED_PATH}" rel="self" type="application/rss+xml" />
    <description>${escapeXml(FEED_DESCRIPTION)}</description>
    <language>en</language>${lastBuild ? `\n    <lastBuildDate>${rfc822(lastBuild)}</lastBuildDate>` : ''}
${items.join('\n')}
  </channel>
</rss>
`;
}
