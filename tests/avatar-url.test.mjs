import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizePeerAvatarUrl } from '../src/lib/avatarUrl.ts';

test('sanitizePeerAvatarUrl allows Telegram and Supabase public storage HTTPS avatars', () => {
  const tg = 'https://t.me/i/userpic/320/abc.jpg';
  assert.equal(sanitizePeerAvatarUrl(tg), tg);

  const cdn = 'https://cdn4.t.me/i/userpic/320/abc.jpg';
  assert.equal(sanitizePeerAvatarUrl(cdn), cdn);

  const sb = 'https://xyzcompany.supabase.co/storage/v1/object/public/avatars/user1/avatar.jpg';
  assert.equal(sanitizePeerAvatarUrl(sb), sb);
});

test('sanitizePeerAvatarUrl rejects untrusted hosts, non-https, spoofed suffixes and bad types', () => {
  const rejected = [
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
