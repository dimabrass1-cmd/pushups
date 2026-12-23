import { admin, APP_URL, getSecret } from './common.ts';

type Lang = 'en' | 'ru' | 'zh' | 'pt' | 'es' | 'ja' | 'ko' | 'ar';

const CAM_KO = '\uCE74\uBA54\uB77C';

function botLang(code: unknown): Lang {
  const p = String(code || '').toLowerCase().replace('_', '-').split('-')[0];
  if (p === 'zh' || p === 'cn') return 'zh';
  if (p === 'pt' || p === 'br') return 'pt';
  if (p === 'es' || p === 'ja' || p === 'ko' || p === 'ar' || p === 'ru' || p === 'en') return p as Lang;
  return 'en';
}

function b64(s: string): string {
  return new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));
}

const T: Record<Lang, Record<string, string>> = {
  en: {
    welcome: b64('SGksIHtuYW1lfSEgSSBhbSA8Yj5QaWNrbGU8L2I+LiBJIHdpbGwgY291bnQgeW91ciByZXBzIG9uIGNhbWVyYSwgdHJhY2sgeW91ciBkYWlseSBzdHJlYWsgYW5kIGNoZWVyIHlvdSBvbiB3aGVuIG1vdGl2YXRpb24gcnVucyBsb3cuCgpUYXAgdGhlIGJ1dHRvbiBiZWxvdyDigJQgeW91ciBmaXJzdCBnb2FsIGlzIHJlYWR5IQ=='),
    champion: b64('Y2hhbXBpb24='),
    friend: b64('RnJpZW5k'),
    challenge: b64('8J+SqiA8Yj57Y25hbWV9PC9iPiBjaGFsbGVuZ2VzIHlvdSEKU2NvcmUgdG8gYmVhdDogPGI+e3JlcHN9PC9iPiByZXBzLgpUYXAgdGhlIGJ1dHRvbiDigJQgSSB3aWxsIGNvdW50IGV2ZXJ5IGhvbmVzdCByZXAgb24gY2FtZXJhLg=='),
    room: b64('8J+UpSBZb3UgaGF2ZSBiZWVuIGludml0ZWQgdG8gYSBQdXNodXAgQmF0dGxlIGR1ZWwhIFRhcCB0aGUgYnV0dG9uLCB0dXJuIG9uIHlvdXIgY2FtZXJhIGFuZCBzaG93IHdobyBpcyB0aGUgdG9wIHBpY2tsZS4='),
    openBtn: b64('8J+lkiBPcGVuIFB1c2h1cCBCYXR0bGU='),
    playBtn: b64('8J+SqiBQbGF5'),
    duelBtn: b64('4pqhIFBsYXkgZHVlbA=='),
    fallbackMsg: b64('SSBhbSBoZXJlISBJZiB5b3VyIHN0cmVhayBpcyBhbGl2ZSwgaXQgaXMgYSBncmVhdCB0aW1lIGZvciBhIGZldyByZXBzLiBUYXAgdGhlIGJ1dHRvbiB0byBvcGVuIHRoZSBnYW1lIPCfpZI='),
    payAlready: b64('UGF5bWVudCBhbHJlYWR5IGNyZWRpdGVkIOKAlCB5b3VyIGF0dGVtcHRzIGFyZSBvbiB5b3VyIGJhbGFuY2Uh'),
    paySuccess: b64('4q2QIFBheW1lbnQgcmVjZWl2ZWQhIENyZWRpdGVkIDxiPit7dGlja2V0c308L2I+IGR1ZWwgYXR0ZW1wdHMuCkJhbGFuY2Ugbm93OiA8Yj57YmFsYW5jZX08L2I+LiBBIHdpbiBnaXZlcyBhbm90aGVyIGJvbnVzIGF0dGVtcHQh'),
    preErr: b64('VGhpcyBpbnZvaWNlIGlzIGludmFsaWQgb3IgYWxyZWFkeSBwYWlkLiBQbGVhc2UgY3JlYXRlIGEgbmV3IG9uZSBpbiB0aGUgYXBwLg=='),
  },
  ru: {
    welcome: b64('0J/RgNC40LLQtdGCLCB7bmFtZX0hINCvIOKAlCA8Yj7QntCz0YPRgNGH0LjQujwvYj4uINCR0YPQtNGDINGB0YfQuNGC0LDRgtGMINGC0LLQvtC4INC+0YLQttC40LzQsNC90LjRjyDQutCw0LzQtdGA0L7QuSwg0LLQtdGB0YLQuCDRgdC10YDQuNGOINC00L3QtdC5INC4INC/0L7QtNCx0LDQtNGA0LjQstCw0YLRjCwg0LrQvtCz0LTQsCDQu9C10L3RjCDQv9C+0LHQtdC20LTQsNC10YIuCgrQltC80Lgg0LrQvdC+0L/QutGDINC90LjQttC1IOKAlCDQv9C10YDQstCw0Y8g0YbQtdC70Ywg0YPQttC1INC20LTRkdGCIQ=='),
    champion: b64('0YfQtdC80L/QuNC+0L0='),
    friend: b64('0JTRgNGD0LM='),
    challenge: b64('8J+SqiA8Yj57Y25hbWV9PC9iPiDQsdGA0L7RgdCw0LXRgiDRgtC10LHQtSDQstGL0LfQvtCyIQrQoNC10LfRg9C70YzRgtCw0YIsINC60L7RgtC+0YDRi9C5INC90YPQttC90L4g0L/QvtCx0LjRgtGMOiA8Yj57cmVwc308L2I+INC/0L7QstGC0L7RgNC10L3QuNC5LgrQndCw0LbQvNC4INC60L3QvtC/0LrRgyDigJQg0Y8g0L/QvtGB0YfQuNGC0LDRjiDQutCw0LbQtNC+0LUg0YfQtdGB0YLQvdC+0LUg0L/QvtCy0YLQvtGA0LXQvdC40LUg0LrQsNC80LXRgNC+0Lku'),
    room: b64('8J+UpSDQotC10LHRjyDQv9GA0LjQs9C70LDRgdC40LvQuCDQsiDQtNGD0Y3Qu9GMIFB1c2h1cCBCYXR0bGUhINCW0LzQuCDQutC90L7Qv9C60YMg4oCUINC/0L7QtNC60LvRjtGH0LDQuSDQutCw0LzQtdGA0YMg0Lgg0L/QvtC60LDQttC4LCDQutGC0L4g0YLRg9GCINCz0LvQsNCy0L3Ri9C5INC+0LPRg9GA0LXRhi4='),
    openBtn: b64('8J+lkiDQntGC0LrRgNGL0YLRjCBQdXNodXAgQmF0dGxl'),
    playBtn: b64('8J+SqiDQmNCz0YDQsNGC0Yw='),
    duelBtn: b64('4pqhINCh0YvQs9GA0LDRgtGMINC00YPRjdC70Yw='),
    fallbackMsg: b64('0K8g0L3QsCDRgdCy0Y/Qt9C4ISDQldGB0LvQuCDRgdC10YDQuNGPINC10YnRkSDQttC40LLQsCDigJQg0YHQsNC80L7QtSDQstGA0LXQvNGPINGB0LTQtdC70LDRgtGMINC/0LDRgNGDINC+0YLQttC40LzQsNC90LjQuS4g0J3QsNC20LzQuCDQutC90L7Qv9C60YMsINGH0YLQvtCx0Ysg0L7RgtC60YDRi9GC0Ywg0LjQs9GA0YMg8J+lkg=='),
    payAlready: b64('0J7Qv9C70LDRgtCwINGD0LbQtSDRg9GH0YLQtdC90LAg4oCUINC/0L7Qv9GL0YLQutC4INC90LAg0YLQstC+0ZHQvCDRgdGH0LXRgtGDIQ=='),
    paySuccess: b64('4q2QINCe0L/Qu9Cw0YLQsCDQv9GA0L7RiNC70LAhINCd0LDRh9C40YHQu9C10L3QviA8Yj4re3RpY2tldHN9PC9iPiDQv9C+0L/Ri9GC0L7QuiDQtNGD0Y3Qu9C10LkuCtCh0LXQudGH0LDRgSDQsiDQt9Cw0L/QsNGB0LU6IDxiPntiYWxhbmNlfTwvYj4uINCf0L7QsdC10LTQsCDQtNCw0ZHRgiDQtdGJ0ZEgKzEg0LHQvtC90YPRgdC90YPRjiDQv9C+0L/Ri9GC0LrRgyE='),
    preErr: b64('0KHRh9GR0YIg0L3QtdC00LXQudGB0YLQstC40YLQtdC70LXQvSDQuNC70Lgg0YPQttC1INC+0L/Qu9Cw0YfQtdC9LiDQodC+0LfQtNCw0Lkg0L3QvtCy0YvQuSDQsiDQv9GA0LjQu9C+0LbQtdC90LjQuC4='),
  },
  zh: {
    welcome: b64('5L2g5aW977yMe25hbWV977yB5oiR5pivPGI+5bCP6buE55OcPC9iPuOAguaIkeS8mueUqOaRhOWDj+WktOW4ruS9oOiuoeaVsOOAgeiusOW9lei/nue7reaJk+WNoeWkqeaVsO+8jOW5tuWcqOS9oOaDs+WBt+aHkuaXtuS4uuS9oOWKoOayueOAggoK54K55Ye75LiL5pa55oyJ6ZKu4oCU4oCU5L2g55qE56ys5LiA5Liq55uu5qCH5bey57uP5Zyo562J5L2g5LqG77yB'),
    champion: b64('5Yag5Yab'),
    friend: b64('5pyL5Y+L'),
    challenge: b64('8J+SqiA8Yj57Y25hbWV9PC9iPiDlkJHkvaDlj5HotbfmjJHmiJjvvIEK6ZyA6KaB6LaF6LaK55qE5oiQ57up77yaPGI+e3JlcHN9PC9iPiDmrKHjgIIK54K55Ye75oyJ6ZKu4oCU4oCU5oiR5Lya55So5pGE5YOP5aS05YeG56Gu6K6h5pWw5q+P5LiA5qyh44CC'),
    room: b64('8J+UpSDkvaDmlLbliLDkuoYgUHVzaHVwIEJhdHRsZSDlr7nlhrPpgoDor7fvvIHngrnlh7vmjInpkq7jgIHmiZPlvIDmkYTlg4/lpLTvvIznnIvnnIvosIHmmK/lpLTlj7flsI/pu4Tnk5zjgII='),
    openBtn: b64('8J+lkiDmiZPlvIAgUHVzaHVwIEJhdHRsZQ=='),
    playBtn: b64('8J+SqiDlvIDlp4s='),
    duelBtn: b64('4pqhIOW8gOWni+WvueWGsw=='),
    fallbackMsg: b64('5oiR5Zyo5ZGi77yB6LaB6L+e57ut5omT5Y2h6L+Y5Zyo77yM5b+r5YGa5Yeg5Liq5L+v5Y2n5pKR5ZCn44CC54K55Ye75oyJ6ZKu6L+b5YWl5ri45oiPIPCfpZI='),
    payAlready: b64('5LuY5qy+5bey6K6w5b2V4oCU4oCU5qyh5pWw5bey5Zyo5L2g55qE6LSm5oi35Lit77yB'),
    paySuccess: b64('4q2QIOS7mOasvuaIkOWKn++8geW3suWFpei0piA8Yj4re3RpY2tldHN9PC9iPiDmrKHlr7nlhrPmnLrkvJrjgIIK5b2T5YmN5L2Z6aKd77yaPGI+e2JhbGFuY2V9PC9iPuOAguiOt+iDnOi/mOS8mumineWklui1oOmAgeS4gOasoe+8gQ=='),
    preErr: b64('6LSm5Y2V5peg5pWI5oiW5bey5pSv5LuY44CC6K+35Zyo5bqU55So5Lit6YeN5paw5Yib5bu644CC'),
  },
  pt: {
    welcome: b64('T2zDoSwge25hbWV9ISBFdSBzb3UgbyA8Yj5QaWNrbGU8L2I+LiBWb3UgY29udGFyIHN1YXMgcmVwZXRpw6fDtWVzIHBlbGEgY8OibWVyYSwgYWNvbXBhbmhhciBzdWEgc2VxdcOqbmNpYSBlIHRvcmNlciBwb3Igdm9jw6ouCgpUb3F1ZSBubyBib3TDo28gYWJhaXhvIOKAlCBzdWEgcHJpbWVpcmEgbWV0YSBqw6EgZXN0w6EgcHJvbnRhIQ=='),
    champion: b64('Y2FtcGXDo28='),
    friend: b64('QW1pZ28='),
    challenge: b64('8J+SqiA8Yj57Y25hbWV9PC9iPiBkZXNhZmlvdSB2b2PDqiEKUmVzdWx0YWRvIGEgc3VwZXJhcjogPGI+e3JlcHN9PC9iPiByZXBldGnDp8O1ZXMuClRvcXVlIG5vIGJvdMOjbyDigJQgdm91IGNvbnRhciBjYWRhIHJlcGV0acOnw6NvIGhvbmVzdGEgbmEgY8OibWVyYS4='),
    room: b64('8J+UpSBWb2PDqiBmb2kgY29udmlkYWRvIHBhcmEgdW0gZHVlbG8gbm8gUHVzaHVwIEJhdHRsZSEgVG9xdWUgbm8gYm90w6NvLCBsaWd1ZSBhIGPDom1lcmEgZSBtb3N0cmUgcXVlbSBtYW5kYS4='),
    openBtn: b64('8J+lkiBBYnJpciBQdXNodXAgQmF0dGxl'),
    playBtn: b64('8J+SqiBKb2dhcg=='),
    duelBtn: b64('4pqhIER1ZWxhcg=='),
    fallbackMsg: b64('RXN0b3UgcG9yIGFxdWkhIFNlIHN1YSBzZXF1w6puY2lhIGVzdGl2ZXIgdml2YSwgw6kgaG9yYSBkZSBmYXplciB1bWFzIGZsZXjDtWVzLiBUb3F1ZSBubyBib3TDo28gcGFyYSBhYnJpciBvIGpvZ28g8J+lkg=='),
    payAlready: b64('UGFnYW1lbnRvIGrDoSBjcmVkaXRhZG8g4oCUIHN1YXMgdGVudGF0aXZhcyBlc3TDo28gbmEgY29udGEh'),
    paySuccess: b64('4q2QIFBhZ2FtZW50byBhcHJvdmFkbyEgQWRpY2lvbmFkbyA8Yj4re3RpY2tldHN9PC9iPiBkdWVsb3MuClNhbGRvIGF0dWFsOiA8Yj57YmFsYW5jZX08L2I+LiBWaXTDs3JpYSBkw6EgbWFpcyArMSB0ZW50YXRpdmEgYsO0bnVzIQ=='),
    preErr: b64('Q29icmFuw6dhIGludsOhbGlkYSBvdSBqw6EgcGFnYS4gQ3JpZSB1bWEgbm92YSBubyBhcGxpY2F0aXZvLg=='),
  },
  es: {
    welcome: b64('wqFIb2xhLCB7bmFtZX0hIFNveSA8Yj5QaWNrbGU8L2I+LiBDb250YXLDqSB0dXMgcmVwZXRpY2lvbmVzIGNvbiBsYSBjw6FtYXJhLCBzZWd1aXLDqSB0dSByYWNoYSB5IHRlIGFuaW1hcsOpIGN1YW5kbyBmYWx0ZSBtb3RpdmFjacOzbi4KCsKhVG9jYSBlbCBib3TDs24gZGUgYWJham8g4oCUIHR1IHByaW1lcmEgbWV0YSB0ZSBlc3BlcmEh'),
    champion: b64('Y2FtcGXDs24='),
    friend: b64('QW1pZ28='),
    challenge: b64('8J+SqiDCoTxiPntjbmFtZX08L2I+IHRlIGRlc2Fmw61hIQpNZXRhIGEgc3VwZXJhcjogPGI+e3JlcHN9PC9iPiByZXBldGljaW9uZXMuClRvY2EgZWwgYm90w7NuIOKAlCBjb250YXLDqSBjYWRhIHJlcGV0aWNpw7NuIGhvbmVzdGEgY29uIGxhIGPDoW1hcmEu'),
    room: b64('8J+UpSDCoVRlIGludml0YXJvbiBhIHVuIGR1ZWxvIGVuIFB1c2h1cCBCYXR0bGUhIFRvY2EgZWwgYm90w7NuLCBlbmNpZW5kZSBsYSBjw6FtYXJhIHkgZGVtdWVzdHJhIHF1acOpbiBtYW5kYS4='),
    openBtn: b64('8J+lkiBBYnJpciBQdXNodXAgQmF0dGxl'),
    playBtn: b64('8J+SqiBKdWdhcg=='),
    duelBtn: b64('4pqhIER1ZWxv'),
    fallbackMsg: b64('wqFBcXXDrSBlc3RveSEgU2kgdHUgcmFjaGEgc2lndWUgdml2YSwgZXMgYnVlbiBtb21lbnRvIHBhcmEgdW5hcyBmbGV4aW9uZXMuIFRvY2EgZWwgYm90w7NuIHBhcmEgYWJyaXIgZWwganVlZ28g8J+lkg=='),
    payAlready: b64('UGFnbyB5YSBhY3JlZGl0YWRvIOKAlCB0dXMgaW50ZW50b3MgZXN0w6FuIGVuIHR1IHNhbGRvIQ=='),
    paySuccess: b64('4q2QIMKhUGFnbyBjb21wbGV0YWRvISBTZSBhw7FhZGllcm9uIDxiPit7dGlja2V0c308L2I+IGludGVudG9zLgpTYWxkbyBhY3R1YWw6IDxiPntiYWxhbmNlfTwvYj4uIMKhVW5hIHZpY3RvcmlhIGRhICsxIGludGVudG8gZXh0cmEh'),
    preErr: b64('RmFjdHVyYSBubyB2w6FsaWRhIG8geWEgcGFnYWRhLiBDcmVhIHVuYSBudWV2YSBlbiBsYSBhcHAu'),
  },
  ja: {
    welcome: b64('44GT44KT44Gr44Gh44Gv44CBe25hbWV944GV44KT77yB44G844GP44GvPGI+44OU44Kv44Or44K5PC9iPuOAguOCq+ODoeODqeOBp+WbnuaVsOOCkuaVsOOBiOOBpuOAgemAo+e2muaXpeaVsOOCkuiomOmMsuOBl+OAgeOChOOCi+awl+OBjOWHuuOBquOBhOaZguOCguW/nOaPtOOBmeOCi+OCiOOAggoK5LiL44Gu44Oc44K/44Oz44KS5oq844GX44Gm44GtIOKAlCDmnIDliJ3jga7nm67mqJnjgYzlvoXjgaPjgabjgYTjgovjgojvvIE='),
    champion: b64('44OB44Oj44Oz44OU44Kq44Oz'),
    friend: b64('5Y+L6YGU'),
    challenge: b64('8J+SqiA8Yj57Y25hbWV9PC9iPuOBi+OCieOBruaMkeaIpueKtu+8gQrnm67mqJnjga8gPGI+e3JlcHN9PC9iPiDlm57jgIIK44Oc44K/44Oz44KS5oq844GX44Gm44GtIOKAlCDjgqvjg6Hjg6njgafmraPnm7Tjgavjgqvjgqbjg7Pjg4jjgZnjgovjgojjgII='),
    room: b64('8J+UpSBQdXNodXAgQmF0dGxlIOOBruWvvuaxuuOBq+aLm+W+heOBleOCjOOBvuOBl+OBn++8geODnOOCv+ODs+OCkuaKvOOBl+OBpuOCq+ODoeODqeOCkuOCquODs+OBq+OBl+OAgeiqsOOBjOS4gOeVquOBruODlOOCr+ODq+OCueOBi+imi+OBm+OBpOOBkeOCiOOBhuOAgg=='),
    openBtn: b64('8J+lkiBQdXNodXAgQmF0dGxlIOOCkumWi+OBjw=='),
    playBtn: b64('8J+SqiDjg5fjg6zjgqQ='),
    duelBtn: b64('4pqhIOWvvuaxuuOBmeOCiw=='),
    fallbackMsg: b64('44GT44GT44Gr44GE44KL44KI77yB6YCj57aa6KiY6Yyy44GM57aa44GE44Gm44GE44KL44Gq44KJ44CB6IWV56uL44Gm44KS44GE44GP44Gk44GL44KE44KL44OB44Oj44Oz44K544CC44Oc44K/44Oz44Gn44Ky44O844Og44KS6ZaL44GE44Gm44GtIPCfpZI='),
    payAlready: b64('44GK5pSv5omV44GE44Gv5Y+N5pig5riI44G/44Gn44GZIOKAlCDlm57mlbDjgYzmrovpq5jjgavov73liqDjgZXjgozjgabjgYTjgb7jgZnvvIE='),
    paySuccess: b64('4q2QIOOBiuaUr+aJleOBhOWujOS6hu+8geWvvuaxuuODgeOCseODg+ODiOOBjCA8Yj4re3RpY2tldHN9PC9iPiDlm57liIbov73liqDjgZXjgozjgb7jgZfjgZ/jgIIK54++5Zyo44Gu5q6L6auY77yaPGI+e2JhbGFuY2V9PC9iPuOAguWLneWIqeOBmeOCi+OBqOOBleOCieOBqyArMSDlm57jg5zjg7zjg4rjgrnvvIE='),
    preErr: b64('6KuL5rGC5pu444GM54Sh5Yq544GL44CB44GZ44Gn44Gr5pSv5omV44GE5riI44G/44Gn44GZ44CC44Ki44OX44Oq44Gn5paw44GX44GP5L2c5oiQ44GX44Gm44GP44Gg44GV44GE44CC'),
  },
  ko: {
    welcome: b64('7JWI64WV7ZWY7IS47JqULCB7bmFtZX3ri5ghIOyggOuKlCA8Yj7tlLztgbQ8L2I+7J207JeQ7JqULiDtmp/siJjrpbwg7J6Q64+Z7Jy866GcIOyEuOqzoCDsl7Dsho0g6riw66Gd7J2EIOq0gOumrO2VmOupsCwg7J2Y7KeA6rCAIOyVve2VtOyniCDrlYwg7J2R7JuQ7ZW0IOykhOqyjOyalC4KCuyVhOuemCDrsoTtirzsnYQg64iE66W07IS47JqUIOKAlCDssqsg67KI7Ke4IOuqqe2RnOqwgCDquLDri6Trpqzqs6Ag7J6I7Ja07JqUIQ=='),
    champion: b64('7LGU7ZS87Ja4'),
    friend: b64('7Lmc6rWs'),
    challenge: b64('8J+SqiA8Yj57Y25hbWV9PC9iPuuLmOydtCDrj4TsoITsnYQg67O464OI7Ja07JqUIQrsnbTqsqjslbwg7ZWgIOq4sOuhnTogPGI+e3JlcHN9PC9iPu2ajC4K67KE7Yq87J2EIOuIhOultOyEuOyalCDigJQg7Lm066mU652866GcIO2VnCDrsojslKkg7KCV7ZmV7Z6IIOyEuOyWtOuTnOumtOqyjOyalC4='),
    room: b64('8J+UpSBQdXNodXAgQmF0dGxlIOqysO2IrOyXkCDstIjrjIDrkJDslrTsmpQhIOuyhO2KvOydhCDriITrpbTqs6Ag7Lm066mU652866W8IOy8nOyEnCDstZzqs6DsnZgg7ZS87YG07J20IOuIhOq1sOyngCDrs7Tsl6zso7zshLjsmpQu'),
    openBtn: b64('8J+lkiBQdXNodXAgQmF0dGxlIOyXtOq4sA=='),
    playBtn: b64('8J+SqiDtlIzroIjsnbQ='),
    duelBtn: b64('4pqhIOqysO2IrO2VmOq4sA=='),
    fallbackMsg: b64('7Jes6riwIOyeiOyWtOyalCEg7Jew7IaNIOq4sOuhneydtCDslYTsp4Eg7IK07JWEIOyeiOuLpOuptCDsp4DquIjsnbQg67CU66GcIO2RuOyLnOyXhSDtlaAg7Iuc6rCEIQ=='),
    payAlready: b64('6rKw7KCc6rCAIOydtOuvuCDrsJjsmIHrkJjsl4jsirXri4jri6Qg4oCUIOyelOyVoeyXkCDtmp/siJjqsIAg7LaU6rCA65CY7JeI7Ja07JqUIQ=='),
    paySuccess: b64('4q2QIOqysOygnCDsmYTro4whIOqysO2IrCDtmp/siJjqsIAgPGI+K3t0aWNrZXRzfTwvYj7rsogg7LaU6rCA65CQ7Ja07JqULgrtmITsnqwg7J6U7JWhOiA8Yj57YmFsYW5jZX08L2I+LiDsirnrpqztlZjrqbQgKzHtmowg642UIOuwm+yVhOyalCE='),
    preErr: b64('7LKt6rWs7ISc6rCAIOycoO2aqO2VmOyngCDslYrqsbDrgpgg7J2066+4IOqysOygnOuQmOyXiOyKteuLiOuLpC4g7JWx7JeQ7IScIOyDiOuhnCDrp4zrk6TslrQg7KO87IS47JqULg=='),
  },
  ar: {
    welcome: b64('2YXYsdit2KjYp9mLINmK2Kcge25hbWV9ISDYo9mG2KcgPGI+2KfZhNmF2K7ZhNmEPC9iPi4g2LPYo9it2LPYqCDYqtmD2LHYp9ix2KfYqtmDINio2KfZhNmD2KfZhdmK2LHYpyDZiNij2KrYp9io2Lkg2LPZhNiz2YTYqtmDINin2YTZitmI2YXZitipINmI2KPYtNis2LnZgyDYudmG2K/ZhdinINmK2YbZgti1INin2YTYrdmF2KfYsy4KCtin2LbYuti3INin2YTYstixINio2KfZhNij2LPZgdmEIOKAlCDZh9iv2YHZgyDYp9mE2KPZiNmEINio2KfZhtiq2LjYp9ix2YMh'),
    champion: b64('2KfZhNio2LfZhA=='),
    friend: b64('2LXYr9mK2YI='),
    challenge: b64('8J+SqiA8Yj57Y25hbWV9PC9iPiDZitiq2K3Yr9in2YMhCtin2YTZhtiq2YrYrNipINin2YTZhdi32YTZiNioINin2YTYqti62YTYqCDYudmE2YrZh9inOiA8Yj57cmVwc308L2I+INiq2YPYsdin2LEuCtin2LbYuti3INin2YTYstixIOKAlCDYs9ij2K3Ys9ioINmD2YQg2KrZg9ix2KfYsSDYtdit2YrYrSDYqNin2YTZg9in2YXZitix2Kcu'),
    room: b64('8J+UpSDYqtmF2Kog2K/YudmI2KrZgyDYpdmE2Ykg2YXYqNin2LHYstipINmB2YogUHVzaHVwIEJhdHRsZSEg2KfYtti62Lcg2KfZhNiy2LEg2YjYtNi62ZHZhCDYp9mE2YPYp9mF2YrYsdinINmI2KPYq9io2Kog2YXZhiDZh9mIINin2YTZhdiu2YTZhCDYp9mE2KPZiNmELg=='),
    openBtn: b64('8J+lkiDYp9mB2KrYrSBQdXNodXAgQmF0dGxl'),
    playBtn: b64('8J+SqiDYp9mE2LnYqA=='),
    duelBtn: b64('4pqhINin2KjYr9ijINin2YTZhdio2KfYsdiy2Kk='),
    fallbackMsg: b64('2KPZhtinINmH2YbYpyEg2KXYsNinINmD2KfZhtiqINiz2YTYs9mE2KrZgyDZhdinINiy2KfZhNiqINit2YrYqSDZgdmH2LDYpyDZh9mIINin2YTZiNmC2Kog2KfZhNmF2YbYp9iz2Kgg2YTYqNi52LYg2KfZhNi22LrYty4g2KfYtti62Lcg2KfZhNiy2LEg2YTZgdiq2K0g2KfZhNmE2LnYqNipIPCfpZI='),
    payAlready: b64('2KrZhSDYqtiz2KzZitmEINin2YTYr9mB2Lkg2KjYp9mE2YHYudmEIOKAlCDYp9mE2YXYrdin2YjZhNin2Kog2YHZiiDYsdi12YrYr9mDIQ=='),
    paySuccess: b64('4q2QINiq2YUg2KfZhNiv2YHYuSDYqNmG2KzYp9itISDYqtmF2Kog2KXYttin2YHYqSA8Yj4re3RpY2tldHN9PC9iPiDZhdit2KfZiNmE2KfYqiDZhdio2KfYsdiy2KkuCtin2YTYsdi12YrYryDYp9mE2K3Yp9mE2Yo6IDxiPntiYWxhbmNlfTwvYj4uINin2YTZgdmI2LIg2YrZhdmG2K0g2YXYrdin2YjZhNipINil2LbYp9mB2YrYqSE='),
    preErr: b64('2KfZhNmB2KfYqtmI2LHYqSDYutmK2LEg2LXYp9mE2K3YqSDYo9mIINiq2YUg2K/Zgdi52YfYpyDYqNin2YTZgdi52YQuINij2YbYtNimINmB2KfYqtmI2LHYqSDYrNiv2YrYr9ipINmB2Yog2KfZhNiq2LfYqNmK2YIu'),
  },
};

function fill(tpl: string, vars: Record<string, string | number>): string {
  return tpl.replace(/\{(\w+)\}/g, (_m, k: string) => (vars[k] !== undefined ? String(vars[k]) : `{${k}}`));
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return new Response('ok');
  const secret = await getSecret('webhook_secret');
  if (secret && req.headers.get('x-telegram-bot-api-secret-token') !== secret) {
    return new Response('forbidden', { status: 403 });
  }
  try {
    const update = await req.json();
    const token = await getSecret('bot_token');

    const pre = update?.pre_checkout_query;
    if (pre && pre.id && pre.from?.id) {
      const { data: valid } = await admin().rpc('pb_check_pre_checkout', {
        p_payload: String(pre.invoice_payload || ''),
        p_amount: Number(pre.total_amount) || 0,
        p_currency: String(pre.currency || ''),
        p_tg_id: Number(pre.from.id),
      });
      if (token) {
        await fetch(`https://api.telegram.org/bot${token}/answerPreCheckoutQuery`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pre_checkout_query_id: pre.id,
            ok: valid === true,
            ...(valid === true ? {} : { error_message: T[botLang(pre.from?.language_code)].preErr }),
          }),
        });
      }
      return new Response('ok');
    }

    const msg = update?.message;
    if (msg && msg.chat?.type === 'private' && msg.from && msg.successful_payment) {
      const pay = msg.successful_payment;
      if (pay.currency === 'XTR' && typeof pay.invoice_payload === 'string' && pay.invoice_payload.startsWith('duel_')) {
        const { data: r } = await admin().rpc('pb_credit_duel_payment', {
          p_payload: pay.invoice_payload,
          p_charge_id: String(pay.telegram_payment_charge_id || ''),
          p_tg_id: Number(msg.from.id),
        });
        if (token && r?.ok) {
          const t = T[botLang(msg.from?.language_code)];
          const text = r.already
            ? t.payAlready
            : fill(t.paySuccess, { tickets: r.tickets, balance: r.duelTickets });
          await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: msg.chat.id, text, parse_mode: 'HTML',
              reply_markup: { inline_keyboard: [[{ text: t.duelBtn, web_app: { url: `${APP_URL}#/duel` } }]] },
            }),
          });
        } else {
          console.error('duel payment credit failed', JSON.stringify(r));
        }
      }
      return new Response('ok');
    }

    if (msg && msg.chat?.type === 'private' && msg.from && msg.text) {
      const from = msg.from;
      const lang = botLang(from.language_code);
      const t = T[lang];
      const db = admin();
      const text = String(msg.text || '').trim();

      if (text.startsWith('/start')) {
        const { data: uid } = await db.rpc('pb_ensure_profile', {
          p_tg_id: from.id, p_username: from.username || '', p_first_name: from.first_name || '',
          p_photo_url: null, p_tz: 'Europe/Moscow',
        });
        if (uid) await db.from('profiles').update({ bot_started: true }).eq('id', uid);
        const parts = text.split(/\s+/);
        const payload = (parts[1] || '').trim();
        let openUrl = APP_URL;
        let greeting = fill(t.welcome, { name: escHtml(from.first_name || t.champion) });
        if (/^ch_[a-f0-9]{10}$/.test(payload)) {
          openUrl = `${APP_URL}?startapp=${payload}`;
          const { data: ch } = await db.from('challenges').select('creator_id, exercise, creator_reps').eq('code', payload).maybeSingle();
          let cname = t.friend;
          if (ch?.creator_id) {
            const { data: cp } = await db.from('profiles').select('display_name, username').eq('id', ch.creator_id).maybeSingle();
            cname = cp?.display_name || cp?.username || cname;
          }
          greeting = fill(t.challenge, { cname: escHtml(cname), reps: ch?.creator_reps || 0 });
        } else if (payload.startsWith('room_')) {
          const code = payload.slice(5).replace(/[^a-z0-9]/g, '').slice(0, 20);
          if (code) openUrl = `${APP_URL}?startapp=${encodeURIComponent('room_' + code)}`;
          greeting = t.room;
        }
        await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: msg.chat.id, text: greeting, parse_mode: 'HTML',
            reply_markup: { inline_keyboard: [[{ text: t.openBtn, web_app: { url: openUrl } }]] },
          }),
        });
      } else if (!text.startsWith('/')) {
        await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: msg.chat.id,
            text: t.fallbackMsg,
            reply_markup: { inline_keyboard: [[{ text: t.playBtn, web_app: { url: APP_URL } }]] },
          }),
        });
      }
    }
  } catch (e) {
    console.error('pb-bot error', e);
  }
  return new Response('ok');
});

function escHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
