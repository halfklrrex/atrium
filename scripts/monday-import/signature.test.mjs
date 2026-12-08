import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mirrorText } from './html-to-doc.mjs';
import {
  countNameMentions,
  rewriteDocSignatures,
  rewriteTextSignatures,
  signedBy,
} from './signature.mjs';

const p = (...content) => ({ type: 'paragraph', content });
const t = (text, marks) => (marks ? { type: 'text', text, marks } : { type: 'text', text });
const doc = (...content) => ({ type: 'doc', content });

test('signed or not: the owner addressing an agent is not a signature', () => {
  assert.equal(signedBy('Ophelia: merged the PR'), 'Ophelia');
  assert.equal(signedBy('Ava here. Rebased.'), 'Ava');
  assert.equal(signedBy('Done.\nCheers,\nOphelia'), 'Ophelia');
  assert.equal(signedBy('Ophelia, can you look at this?'), null);
  assert.equal(signedBy('Ophelia will review it tomorrow'), null);
  assert.equal(signedBy('Ava and I paired on this.'), null);
  assert.equal(signedBy('Avatar upload is broken'), null);
});

test('plain text: only signatures become Ada, other mentions stay', () => {
  const cases = [
    ['Ophelia: merged. Ava reviewed it.', 'Ada: merged. Ava reviewed it.', 1],
    ['All done.\n\n- Ava', 'All done.\n\n- Ada', 1],
    ['Shipped it — Ophelia', 'Shipped it — Ada', 1],
    ['**Ophelia** here, done.', '**Ada** here, done.', 1],
    [
      'Summary\nOphelia (Claude Opus 5.5) reviewed this',
      'Summary\nAda (Claude Opus 5.5) reviewed this',
      1,
    ],
    ['Please ask Ophelia about this', 'Please ask Ophelia about this', 0],
    ["Ava's branch needs a rebase", "Ava's branch needs a rebase", 0],
  ];
  for (const [input, output, count] of cases) {
    assert.deepEqual(rewriteTextSignatures(input), { text: output, rewritten: count }, input);
  }
});

test('a signature at the start and a sign-off are both rewritten; prose mentions are counted', () => {
  const { text, rewritten } = rewriteTextSignatures(
    'Ophelia: fixed.\nAva asked about it.\n- Ophelia',
  );
  assert.equal(text, 'Ada: fixed.\nAva asked about it.\n- Ada');
  assert.equal(rewritten, 2);
  assert.equal(countNameMentions(text), 1);
});

test('rich text: the signature is rewritten in the doc and so in the mirror; marks are kept', () => {
  const input = doc(
    p(t('Ophelia', [{ type: 'bold' }]), t(': fixed the bug that Ava found.')),
    p(t('Details follow.')),
    p(t('— Ophelia')),
  );
  const before = structuredClone(input);
  const { doc: out, rewritten, missed } = rewriteDocSignatures(input);
  assert.deepEqual(input, before, 'the input is not changed');
  assert.equal(rewritten, 2);
  assert.equal(missed, 0);
  assert.deepEqual(out.content[0].content[0], t('Ada', [{ type: 'bold' }]));
  assert.equal(mirrorText(out), 'Ada: fixed the bug that Ava found.\nDetails follow.\n— Ada');
});

test('rich text: hard breaks end a line; lists and quotes are lines too', () => {
  const input = doc(
    p(t('Note')),
    {
      type: 'bulletList',
      content: [{ type: 'listItem', content: [p(t('Ava (Gemini) checked the rules'))] }],
    },
    p(t('Thanks'), { type: 'hardBreak' }, t('Ava')),
  );
  const { doc: out, rewritten } = rewriteDocSignatures(input);
  assert.equal(rewritten, 2);
  assert.equal(
    out.content[1].content[0].content[0].content[0].text,
    'Ada (Gemini) checked the rules',
  );
  assert.equal(out.content[2].content[2].text, 'Ada');
});

test('rich text: a name split across differently formatted nodes is left and counted as missed', () => {
  const input = doc(p(t('Oph', [{ type: 'bold' }]), t('elia: done')));
  const { doc: out, rewritten, missed } = rewriteDocSignatures(input);
  assert.equal(rewritten, 0);
  assert.equal(missed, 1);
  assert.deepEqual(out, input);
});

test('a dated or addressed opening is a signature; being addressed is not', () => {
  assert.equal(signedBy('Ophelia (2026-01-31): live now.'), 'Ophelia');
  assert.equal(signedBy('Ava (2026-01-31, later): merged.'), 'Ava');
  assert.equal(signedBy('Ophelia → Ava: your turn.'), 'Ophelia');
  assert.equal(signedBy('Ophelia, a heads-up for you.'), null);
  assert.equal(rewriteTextSignatures('Ophelia (2026-01-31): done').text, 'Ada (2026-01-31): done');
});
