import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeEntities, htmlToDoc, mirrorText } from './html-to-doc.mjs';

const para = (...content) => ({ type: 'paragraph', content });
const text = (t, marks) => (marks ? { type: 'text', text: t, marks } : { type: 'text', text: t });

test('paragraphs, marks and entities', () => {
  const { doc } = htmlToDoc(
    '<p>Hello <strong>big</strong> <em>new</em> &amp; <u>u</u> <s>s</s> <code>x()</code></p><p>Two&nbsp;&#8212;&#x41;</p>',
  );
  assert.deepEqual(doc.content, [
    para(
      text('Hello '),
      text('big', [{ type: 'bold' }]),
      text(' '),
      text('new', [{ type: 'italic' }]),
      text(' & '),
      text('u', [{ type: 'underline' }]),
      text(' '),
      text('s', [{ type: 'strike' }]),
      text(' '),
      text('x()', [{ type: 'code' }]),
    ),
    para(text('Two —A')),
  ]);
  assert.equal(decodeEntities('&unknown; &#0; &lt;'), '&unknown; &#0; <');
});

test('loose text, divs and line breaks become paragraphs with hard breaks', () => {
  const { doc } = htmlToDoc('Line one<br>Line two<div>Block</div>  ');
  assert.deepEqual(doc.content, [
    para(text('Line one'), { type: 'hardBreak' }, text('Line two')),
    para(text('Block')),
  ]);
});

test('lists, headings, quotes, code and dividers', () => {
  const { doc } = htmlToDoc(
    '<h1>Title</h1><ul><li>a</li><li><p>b</p><ul><li>c</li></ul></li></ul><ol start="3"><li>x</li></ol>' +
      '<blockquote>q</blockquote><pre>let a = 1;\n  b</pre><hr>',
  );
  assert.deepEqual(doc.content[0], {
    type: 'heading',
    attrs: { level: 2 },
    content: [text('Title')],
  });
  assert.equal(doc.content[1].type, 'bulletList');
  assert.equal(doc.content[1].content.length, 2);
  assert.equal(doc.content[1].content[1].content[1].type, 'bulletList');
  assert.deepEqual(doc.content[2].attrs, { start: 3 });
  assert.deepEqual(doc.content[3], { type: 'blockquote', content: [para(text('q'))] });
  assert.deepEqual(doc.content[4], { type: 'codeBlock', content: [text('let a = 1;\n  b')] });
  assert.deepEqual(doc.content[5], { type: 'horizontalRule' });
});

test('links are rewritten; mentions become plain text, never chips', () => {
  const { doc } = htmlToDoc(
    '<p>See <a href="https://x.monday.com/boards/1/pulses/2">it</a> and ' +
      '<a href="https://x.monday.com/boards/1/pulses/2">https://x.monday.com/boards/1/pulses/2</a>, ' +
      'cc <a class="user_mention_editor router" data-mention-type="User" href="https://x.monday.com/users/7">@Sam Rivera</a> ' +
      '<a href="javascript:alert(1)">bad</a></p>',
    {
      rewriteHref: (href) =>
        href.replace('https://x.monday.com/boards/1/pulses/2', 'https://app/i'),
    },
  );
  const nodes = doc.content[0].content;
  assert.deepEqual(nodes[1], text('it', [{ type: 'link', attrs: { href: 'https://app/i' } }]));
  assert.deepEqual(
    nodes[3],
    text('https://app/i', [{ type: 'link', attrs: { href: 'https://app/i' } }]),
  );
  assert.ok(nodes.some((n) => n.text?.includes('@Sam Rivera') && !n.marks));
  assert.ok(!JSON.stringify(doc).includes('"mention"'));
  assert.ok(!JSON.stringify(doc).includes('javascript:'));
});

test('images: resolved ones become image nodes, others a marker', () => {
  const { doc, images, unresolvedImages } = htmlToDoc(
    '<p>Before<img src="https://x/resources/9/a.png"></p><p><img src="https://x/resources/8/b.png"></p>',
    { resolveImage: (src) => (src.includes('/9/') ? { fileId: 'f9' } : null) },
  );
  assert.deepEqual(doc.content[0], para(text('Before')));
  assert.deepEqual(doc.content[1], {
    type: 'image',
    attrs: { fileId: 'f9', alt: '', width: null },
  });
  assert.equal(doc.content[2].content[0].text, '[Image not imported]');
  assert.deepEqual(images, ['f9']);
  assert.deepEqual(unresolvedImages, ['https://x/resources/8/b.png']);
  assert.equal(mirrorText({ type: 'doc', content: [doc.content[1]] }), '[Image]');
});

test('tables keep their cells; the mirror flattens rows', () => {
  const { doc } = htmlToDoc(
    '<table><tbody><tr><th>A</th><th colspan="2">B</th></tr><tr><td>1</td><td>2</td></tr></tbody></table>',
  );
  assert.equal(doc.content[0].type, 'table');
  assert.equal(doc.content[0].content[0].content[1].attrs.colspan, 2);
  assert.equal(mirrorText(doc), 'A B\n1 2');
});

test('scripts and styles are dropped; empty input gives an empty doc and mirror', () => {
  const { doc } = htmlToDoc('<style>p{}</style><script>alert(1)</script><p>ok</p>');
  assert.deepEqual(doc.content, [para(text('ok'))]);
  assert.equal(mirrorText(htmlToDoc('').doc), '');
  assert.equal(mirrorText(htmlToDoc('<p><br></p>').doc), '');
});

test('rewrites addresses written as plain text', () => {
  const doc = htmlToDoc('<p>See https://old.example.com/1 now</p>', {
    rewriteText: (t) => t.replace('old.example.com', 'new.example.com'),
  });
  assert.match(JSON.stringify(doc), /new\.example\.com\/1/);
});
