import { describe, expect, it } from 'vitest';
import { absolutizeUrls, buildRssFeed } from './feed';
import type { ContentItem } from '../content/types';

const post = (over: Partial<ContentItem> & { frontmatter: ContentItem['frontmatter'] }): ContentItem => ({
  slug: 'a-post',
  html: '<p>Hi</p>',
  excerpt: 'Hi',
  ...over,
});

describe('buildRssFeed', () => {
  it('emits one item per dated post with full HTML and an RFC 822 date', () => {
    const xml = buildRssFeed([
      post({ frontmatter: { title: 'Tom & Jerry', date: '2026-10-20', description: 'D', tags: ['ai'] } }),
      post({ slug: 'undated', frontmatter: { title: 'No date' } }),
    ]);
    expect(xml.match(/<item>/g)).toHaveLength(1);
    expect(xml).toContain('<title>Tom &amp; Jerry</title>');
    expect(xml).toContain('<link>https://alafazam.com/blog/a-post</link>');
    expect(xml).toContain('<pubDate>Tue, 20 Oct 2026 00:00:00 GMT</pubDate>');
    expect(xml).toContain('<category>ai</category>');
    expect(xml).toContain('<content:encoded><![CDATA[<p>Hi</p>]]></content:encoded>');
  });

  it('links deck posts instead of embedding their slide HTML', () => {
    const xml = buildRssFeed([
      post({ html: '<section class="slide">x</section>', frontmatter: { date: '2026-10-13', layout: 'deck', description: 'Deck' } }),
    ]);
    expect(xml).not.toContain('class="slide"');
    expect(xml).toContain('This post is a slide deck.');
  });

  it('keeps CDATA intact when the body contains its terminator', () => {
    const xml = buildRssFeed([post({ html: '<code>a]]>b</code>', frontmatter: { date: '2026-01-01' } })]);
    expect(xml).toContain('<![CDATA[<code>a]]]]><![CDATA[>b</code>]]>');
  });
});

describe('absolutizeUrls', () => {
  it('rewrites root-relative links and images but leaves protocol-relative ones', () => {
    expect(absolutizeUrls('<a href="/blog/x"><img src="/images/y.png"></a><img src="//cdn/z.png">')).toBe(
      '<a href="https://alafazam.com/blog/x"><img src="https://alafazam.com/images/y.png"></a><img src="//cdn/z.png">'
    );
  });
});
