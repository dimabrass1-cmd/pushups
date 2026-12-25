import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizePeerAvatarUrl, allowedAvatarImgSrc, EXPECTED_SUPABASE_HOST } from '../src/lib/avatarUrl.ts';
import { SUPABASE_URL } from '../src/lib/env.ts';

test('EXPECTED_SUPABASE_HOST matches SUPABASE_URL hostname', () => {
  assert.equal(EXPECTED_SUPABASE_HOST, new URL(SUPABASE_URL).hostname);
});

test('sanitizePeerAvatarUrl allows Telegram and our Supabase public storage HTTPS avatars', () => {
  const tg = 'https://t.me/i/userpic/320/abc.jpg';
  assert.equal(sanitizePeerAvatarUrl(tg), tg);

  const cdn = 'https://cdn4.t.me/i/userpic/320/abc.jpg';
  assert.equal(sanitizePeerAvatarUrl(cdn), cdn);

  const sb = 'https://jgvzqstclivxjbwjuftp.supabase.co/storage/v1/object/public/avatars/user1/avatar.jpg';
  assert.equal(sanitizePeerAvatarUrl(sb), sb);
});

test('sanitizePeerAvatarUrl rejects untrusted hosts, non-https, spoofed suffixes and bad types', () => {
  const rejected = [
    'https://xyzcompany.supabase.co/storage/v1/object/public/avatars/user1/avatar.jpg',
    'https://evil.supabase.co/storage/v1/object/public/x.png',
    'https://jgvzqstclivxjbwjuftp.supabase.co.evil.example/storage/v1/object/public/x.png',
    'https://t.me@evil.example/a.jpg',
    'https://jgvzqstclivxjbwjuftp.supabase.co@evil.example/a.jpg',
    'https://user:pass@jgvzqstclivxjbwjuftp.supabase.co/storage/v1/object/public/avatars/a.jpg',
    'https://jgvzqstclivxjbwjuftp.supabase.co/storage/v1/object/private/avatars/user1/a.jpg',
    'http://jgvzqstclivxjbwjuftp.supabase.co/storage/v1/object/public/avatars/a.jpg',
    'https://evil.example/track.png',
    'https://t.me.evil.example/a.jpg',
    'http://t.me/i/userpic/x.jpg',
    'http://xyz.supabase.co/storage/v1/object/public/avatars/a.jpg',
    'https://xyz.supabase.co/storage/v1/object/private/avatars/a.jpg',
    'https://notsupabase.co/storage/v1/object/public/avatars/a.jpg',
    'javascript:alert(1)',
    'data:image/png;base64,AAAA',
    'not a url',
    'https://t.me/' + 'a'.repeat(300),
    '',
    null,
    undefined,
    123,
    {},
    [],
  ];
  for (const v of rejected) {
    assert.equal(sanitizePeerAvatarUrl(v), null, `expected null for ${String(v).slice(0, 40)}`);
  }
});

test('allowedAvatarImgSrc allows exact bot persona photos and rejects lookalikes', () => {
  for (const src of ['./img/bots/chloe.jpg', './img/bots/david.jpg', './img/bots/moisha.jpg']) {
    assert.equal(allowedAvatarImgSrc(src), src);
  }
  for (const src of ['./img/bots/evil.jpg', 'img/bots/chloe.jpg', './img/bots/chloe.png', './img/bots/../bots/chloe.jpg', 'javascript:alert(1)']) {
    assert.equal(allowedAvatarImgSrc(src), null);
  }
});
