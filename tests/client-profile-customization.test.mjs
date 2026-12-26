import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveAvatarSrc, resolveAvatarPhotoUrl } from '../src/lib/avatarUrl.ts';
import { centerCropSquare, fileToSquareAvatarDataUrl, MAX_AVATAR_SOURCE_BYTES } from '../src/lib/imageUpload.ts';

const PRESET_KEY = 'flame';
const PRESET_SRC = './img/avatars/p_flame.svg';
const TG_URL = 'https://t.me/i/userpic/320/abc.jpg';
const CUSTOM_URL = `https://jgvzqstclivxjbwjuftp.supabase.co/storage/v1/object/public/avatars/${'1'.repeat(8)}.jpg`;

test('resolveAvatarSrc priority: preset > custom photo > tg avatarUrl', () => {
  assert.equal(resolveAvatarSrc(PRESET_KEY, TG_URL, CUSTOM_URL), PRESET_SRC);
  assert.equal(resolveAvatarSrc(null, TG_URL, CUSTOM_URL), CUSTOM_URL);
  assert.equal(resolveAvatarSrc(undefined, TG_URL, CUSTOM_URL), CUSTOM_URL);
  assert.equal(resolveAvatarSrc('unknown-preset', TG_URL, CUSTOM_URL), CUSTOM_URL);
  assert.equal(resolveAvatarSrc(null, TG_URL, 'https://evil.example.com/a.jpg'), TG_URL);
  assert.equal(resolveAvatarSrc(null, TG_URL, 'data:image/jpeg;base64,AAAA'), TG_URL);
  assert.equal(resolveAvatarSrc(null, null, 'data:image/jpeg;base64,AAAA'), null);
  assert.equal(resolveAvatarSrc(null, TG_URL, null), TG_URL);
  assert.equal(resolveAvatarSrc(null, null, null), null);
  assert.equal(resolveAvatarSrc(undefined, undefined), null);
  assert.equal(resolveAvatarSrc(null, TG_URL), TG_URL);
});

test('resolveAvatarPhotoUrl prefers custom URL and never returns preset paths', () => {
  assert.equal(resolveAvatarPhotoUrl(TG_URL, CUSTOM_URL), CUSTOM_URL);
  assert.equal(resolveAvatarPhotoUrl(TG_URL, 'not-a-url'), TG_URL);
  assert.equal(resolveAvatarPhotoUrl(TG_URL), TG_URL);
  assert.equal(resolveAvatarPhotoUrl(null, null), null);
  assert.equal(resolveAvatarPhotoUrl('./img/avatars/p_flame.svg', null), null);
  assert.equal(resolveAvatarPhotoUrl(TG_URL, 'blob:https://example.com/x'), TG_URL);
});

test('centerCropSquare computes center square crops and rejects invalid sizes', () => {
  assert.deepEqual(centerCropSquare(1000, 2000), { sx: 0, sy: 500, side: 1000 });
  assert.deepEqual(centerCropSquare(2000, 1000), { sx: 500, sy: 0, side: 1000 });
  assert.deepEqual(centerCropSquare(640, 640), { sx: 0, sy: 0, side: 640 });
  assert.throws(() => centerCropSquare(0, 100), /bad image/);
  assert.throws(() => centerCropSquare(-5, 100), /bad image/);
  assert.throws(() => centerCropSquare(NaN, 100), /bad image/);
  assert.throws(() => centerCropSquare(100, Infinity), /bad image/);
});

test('fileToSquareAvatarDataUrl rejects invalid files before touching DOM', async () => {
  assert.equal(MAX_AVATAR_SOURCE_BYTES, 20 * 1024 * 1024);
  await assert.rejects(() => fileToSquareAvatarDataUrl(new Blob(['x'], { type: 'text/plain' })), /bad image file/);
  await assert.rejects(() => fileToSquareAvatarDataUrl(new Blob([], { type: 'image/png' })), /bad image file/);
  await assert.rejects(() => fileToSquareAvatarDataUrl(new Blob(['x'], { type: '' })), /image decode failed/);
  await assert.rejects(() => fileToSquareAvatarDataUrl(null), /bad image file/);
});
