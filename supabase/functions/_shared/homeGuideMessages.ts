import { parsePushLocale } from './pushMessages.ts';
import type { PushLocale } from './pushMessages.ts';

export type GuideLocale = 'ru' | 'en' | 'zh' | 'pt' | 'es' | 'ja' | 'ko' | 'ar';

export function resolveGuideLocale(...candidates: unknown[]): GuideLocale {
  for (const c of candidates) {
    const loc: PushLocale | null = parsePushLocale(c);
    if (loc) return loc;
  }
  return 'ru';
}

export const HOME_GUIDE_COPY: Record<GuideLocale, {
  title: string;
  intro: string;
  ios: string;
  android: string;
  desktop: string;
  outro: string;
  openBtn: string;
}> = {
  ru: {
    title: '📱 <b>Pushup Battle на главном экране</b>',
    intro: 'Открывай игру в 1 касание с рабочего стола, как обычное приложение. Ярлык запускает игру прямо в Telegram — камера и профиль работают как обычно.',
    ios: '🍏 <b>iPhone / iPad (iOS)</b>\nВ Telegram (лучший вариант):\n1. Открой Pushup Battle → меню ⋮ или … в правом верхнем углу.\n2. Выбери Add to Home Screen (На экран “Домой”) → «Добавить».\n3. Или нажми «Добавить на главный экран» в самой игре: Профиль → Настройки или карточка на главной.\nЕсли открыто в Safari:\nНажми «Поделиться» (⬆️ внизу экрана) → Add to Home Screen (На экран “Домой”) → «Добавить».',
    android: '🤖 <b>Android</b>\nВ Telegram:\n1. Нажми ⋮ (три точки) в правом верхнем углу игры.\n2. Выбери «Добавить на главный экран» (Add to Home Screen) и подтверди.\n3. Или используй кнопку «Добавить на главный экран» внутри приложения.\nВ Chrome:\nМеню ⋮ → «Добавить на главный экран» / «Установить приложение» → «Добавить».\n💡 Если иконка не появилась: разреши Telegram добавлять ярлыки и виджеты в настройках телефона и проверь рабочий стол.',
    desktop: '💻 <b>Компьютер (Windows / macOS / Linux)</b>\nЯрлык на рабочий стол нужен только на телефоне. На ПК открывай игру в 1 клик из чата с @pushupbattleapp_bot (кнопка меню в боте) или добавь страницу в закладки: Ctrl+D или ⌘+D.',
    outro: 'Добавь игру на экран — так проще держать ежедневный стрик и не пропускать дуэли!',
    openBtn: '⚔️ Открыть Pushup Battle',
  },
  en: {
    title: '📱 <b>Pushup Battle on Your Home Screen</b>',
    intro: 'Open the game in one tap from your home screen, just like a regular app. The shortcut launches the game right inside Telegram, so the camera and your profile work as usual.',
    ios: '🍏 <b>iPhone / iPad (iOS)</b>\nInside Telegram (best option):\n1. Open Pushup Battle → tap the … or ⋮ menu in the top-right corner.\n2. Choose Add to Home Screen → Add.\n3. Or tap the Add to Home Screen button in the game: Profile → Settings, or the card on the main screen.\nIf opened in Safari:\nTap Share (⬆️ at the bottom of the screen) → Add to Home Screen → Add.',
    android: '🤖 <b>Android</b>\nInside Telegram:\n1. Tap ⋮ (three dots) in the top-right corner of the game.\n2. Choose Add to Home Screen and confirm.\n3. Or use the Add to Home Screen button inside the app.\nIn Chrome:\nMenu ⋮ → Add to Home Screen / Install app → Add.\n💡 If the icon did not appear: allow Telegram to create shortcuts and widgets in your phone settings, then check your home screen.',
    desktop: '💻 <b>Computer (Windows / macOS / Linux)</b>\nA home screen icon is only needed on your phone. On PC, open the game in one click from your chat with @pushupbattleapp_bot (menu button in the bot) or bookmark the page: Ctrl+D or ⌘+D.',
    outro: 'Pin the game to your home screen to keep your daily streak going and never miss a duel!',
    openBtn: '⚔️ Open Pushup Battle',
  },
  zh: {
    title: '📱 <b>将 Pushup Battle 添加到主屏幕</b>',
    intro: '像普通应用一样，从手机主屏幕一键进入游戏。图标会直接打开 Telegram 内的游戏，摄像头和个人资料功能照常使用。',
    ios: '🍏 <b>iPhone / iPad (iOS)</b>\n在 Telegram 内（推荐方式）：\n1. 打开 Pushup Battle → 点击右上角的 … 或 ⋮ 菜单。\n2. 选择 Add to Home Screen（添加到主屏幕）→「添加」。\n3. 或点击游戏内的「添加到主屏幕」按钮：个人资料 → 设置，或首页卡片。\n如果在 Safari 中打开：\n点击底部的分享按钮（⬆️）→ Add to Home Screen（添加到主屏幕）→「添加」。',
    android: '🤖 <b>Android</b>\n在 Telegram 内：\n1. 点击游戏右上角的 ⋮（三个点）。\n2. 选择 Add to Home Screen（添加到主屏幕）并确认。\n3. 或直接使用应用内的「添加到主屏幕」按钮。\n在 Chrome 浏览器中：\n菜单 ⋮ →「添加到主屏幕」/「安装应用」→「添加」。\n💡 如果图标没有出现：请在手机系统设置中允许 Telegram 创建桌面快捷方式和小部件，然后查看主屏幕。',
    desktop: '💻 <b>电脑（Windows / macOS / Linux）</b>\n桌面图标只适用于手机。在电脑上，你可以从与 @pushupbattleapp_bot 的聊天窗口一键打开游戏（机器人菜单按钮），或将页面加入书签：Ctrl+D 或 ⌘+D。',
    outro: '把游戏放到主屏幕，轻松保持每日连续记录，不再错过任何对决！',
    openBtn: '⚔️ 打开 Pushup Battle',
  },
  pt: {
    title: '📱 <b>Pushup Battle na tela inicial</b>',
    intro: 'Abra o jogo com um toque na tela inicial, como um app comum. O atalho abre o jogo direto dentro do Telegram — a câmera e o perfil funcionam como sempre.',
    ios: '🍏 <b>iPhone / iPad (iOS)</b>\nNo Telegram (melhor opção):\n1. Abra o Pushup Battle → toque no menu … ou ⋮ no canto superior direito.\n2. Escolha Add to Home Screen («Adicionar à Tela de Início») → «Adicionar».\n3. Ou toque no botão «Adicionar à Tela de Início» no jogo: Perfil → Configurações, ou no cartão da tela principal.\nSe aberto no Safari:\nToque em Compartilhar (⬆️ na parte inferior da tela) → Add to Home Screen (Adicionar à Tela de Início) → «Adicionar».',
    android: '🤖 <b>Android</b>\nNo Telegram:\n1. Toque em ⋮ (três pontos) no canto superior direito do jogo.\n2. Escolha Add to Home Screen (Adicionar à tela inicial) e confirme.\n3. Ou use o botão «Adicionar à tela inicial» dentro do app.\nNo Chrome:\nMenu ⋮ → «Adicionar à tela inicial» / «Instalar aplicativo» → «Adicionar».\n💡 Se o ícone não aparecer: permita que o Telegram crie atalhos e widgets nas configurações do telefone e confira a tela inicial.',
    desktop: '💻 <b>Computador (Windows / macOS / Linux)</b>\nO atalho na tela inicial é só para o celular. No PC, abra o jogo em um clique pelo chat com @pushupbattleapp_bot (botão de menu do bot) ou salve a página nos favoritos: Ctrl+D ou ⌘+D.',
    outro: 'Deixe o jogo na tela inicial para manter sua sequência diária e não perder nenhum duelo!',
    openBtn: '⚔️ Abrir Pushup Battle',
  },
  es: {
    title: '📱 <b>Pushup Battle en tu pantalla de inicio</b>',
    intro: 'Abre el juego con un toque desde la pantalla de inicio, como cualquier aplicación. El acceso directo abre el juego directamente en Telegram: la cámara y tu perfil funcionan igual que siempre.',
    ios: '🍏 <b>iPhone / iPad (iOS)</b>\nDentro de Telegram (mejor opción):\n1. Abre Pushup Battle → toca el menú … o ⋮ arriba a la derecha.\n2. Elige Add to Home Screen («Añadir a pantalla de inicio») → «Añadir».\n3. O usa el botón «Añadir a pantalla de inicio» dentro del juego: Perfil → Ajustes, o la tarjeta de la pantalla principal.\nSi lo abriste en Safari:\nToca Compartir (⬆️ abajo en la pantalla) → Add to Home Screen (Añadir a pantalla de inicio) → «Añadir».',
    android: '🤖 <b>Android</b>\nEn Telegram:\n1. Toca ⋮ (tres puntos) en la esquina superior derecha del juego.\n2. Elige Add to Home Screen (Añadir a pantalla de inicio) y confirma.\n3. O pulsa el botón «Añadir a pantalla de inicio» dentro de la app.\nEn Chrome:\nMenú ⋮ → «Añadir a pantalla de inicio» / «Instalar aplicación» → «Añadir».\n💡 Si no aparece el icono: permite que Telegram cree accesos directos y widgets en los ajustes del teléfono y revisa la pantalla de inicio.',
    desktop: '💻 <b>Ordenador (Windows / macOS / Linux)</b>\nEl icono en la pantalla de inicio solo hace falta en el móvil. En el PC abre el juego con un clic desde tu chat con @pushupbattleapp_bot (botón de menú del bot) o guarda la página en favoritos: Ctrl+D o ⌘+D.',
    outro: 'Ten el juego a mano en tu pantalla para mantener tu racha diaria y no perderte ningún duelo.',
    openBtn: '⚔️ Abrir Pushup Battle',
  },
  ja: {
    title: '📱 <b>Pushup Battle をホーム画面に追加</b>',
    intro: 'まるで通常のアプリのように、ホーム画面からワンタップでゲームを開けます。アイコンは Telegram 内でゲームを直接起動するので、撮影機能もプロフィールもいつも通り使えます。',
    ios: '🍏 <b>iPhone / iPad (iOS)</b>\nTelegram 内から（おすすめ）:\n1. Pushup Battle を開く → 右上の … または ⋮ メニューをタップ。\n2. Add to Home Screen（ホーム画面に追加）→「追加」の順に選択。\n3. またはゲーム内の「ホーム画面に追加」ボタンをタップ（プロフィール → 設定、またはホーム画面のカード）。\nSafari で開いている場合:\n画面下部の共有ボタン（⬆️）をタップ → Add to Home Screen（ホーム画面に追加）→「追加」。',
    android: '🤖 <b>Android</b>\nTelegram 内から:\n1. ゲーム右上の ⋮（3つの点）をタップ。\n2. Add to Home Screen（ホーム画面に追加）を選んで確認。\n3. またはアプリ内の「ホーム画面に追加」ボタンを利用。\nChrome の場合:\nメニュー ⋮ →「ホーム画面に追加」/「アプリをインストール」→「追加」。\n💡 アイコンが表示されない場合: スマホの設定で Telegram のショートカット・ウィジェット作成を許可し、ホーム画面を確認してください。',
    desktop: '💻 <b>パソコン（Windows / macOS / Linux）</b>\nホーム画面アイコンはスマホ用です。PC では、@pushupbattleapp_bot とのチャット（ボットのメニューボタン）からワンクリックで開くか、ページをブックマークしてください（Ctrl+D または ⌘+D）。',
    outro: 'ゲームをホーム画面に置いて、毎日の連続記録をキープし、デュエルを逃さず参加しよう！',
    openBtn: '⚔️ Pushup Battle を開く',
  },
  ko: {
    title: '📱 <b>Pushup Battle을 홈 화면에 추가하기</b>',
    intro: '일반 앱처럼 홈 화면에서 한 번의 탭으로 게임을 열 수 있습니다. 바로가기 아이콘은 Telegram 안에서 게임을 바로 실행하므로 촬영 기능과 프로필이 평소처럼 작동합니다.',
    ios: '🍏 <b>iPhone / iPad (iOS)</b>\nTelegram 안에서 (권장):\n1. Pushup Battle 열기 → 오른쪽 상단의 … 또는 ⋮ 메뉴 탭.\n2. Add to Home Screen(홈 화면에 추가) → 추가 선택.\n3. 또는 게임 내 「홈 화면에 추가」 버튼 사용: 프로필 → 설정 또는 홈 화면 카드.\nSafari에서 열었다면:\n화면 하단의 공유 버튼(⬆️) 탭 → Add to Home Screen(홈 화면에 추가) → 추가.',
    android: '🤖 <b>Android</b>\nTelegram 안에서:\n1. 게임 오른쪽 상단의 ⋮(점 3개) 탭.\n2. Add to Home Screen(홈 화면에 추가)을 선택하고 확인.\n3. 또는 앱 안의 「홈 화면에 추가」 버튼 사용.\nChrome에서:\n메뉴 ⋮ → 「홈 화면에 추가」 / 「앱 설치」 → 추가.\n💡 아이콘이 보이지 않으면: 기기 설정에서 Telegram이 바로가기와 위젯을 만들도록 허용한 뒤 홈 화면을 확인해 주세요.',
    desktop: '💻 <b>컴퓨터 (Windows / macOS / Linux)</b>\n바탕화면 아이콘은 스마트폰에만 필요합니다. PC에서는 @pushupbattleapp_bot 채팅방(봇 메뉴 버튼)에서 클릭 한 번으로 열거나 페이지를 북마크하세요(Ctrl+D 또는 ⌘+D).',
    outro: '게임을 홈 화면에 두고 매일 스트릭을 이어가며 듀얼을 놓치지 마세요!',
    openBtn: '⚔️ Pushup Battle 열기',
  },
  ar: {
    title: '📱 <b>Pushup Battle على الشاشة الرئيسية</b>',
    intro: 'افتح اللعبة بلمسة واحدة من الشاشة الرئيسية كأي تطبيق عادي. يفتح الاختصار اللعبة مباشرة داخل Telegram، لذا تستمر الكاميرا والملف الشخصي في العمل كالمعتاد.',
    ios: '🍏 <b>iPhone / iPad (iOS)</b>\nداخل Telegram (الطريقة الأفضل):\n1. افتح Pushup Battle ← اضغط على قائمة … أو ⋮ في أعلى اليمين.\n2. اختر Add to Home Screen («إضافة إلى الشاشة الرئيسية») ← «إضافة».\n3. أو اضغط زر «إضافة إلى الشاشة الرئيسية» داخل التطبيق: الملف الشخصي ← الإعدادات، أو البطاقة في الشاشة الرئيسية.\nإذا فتحت الرابط في Safari:\nاضغط زر المشاركة (⬆️ أسفل الشاشة) ← Add to Home Screen (إضافة إلى الشاشة الرئيسية) ← «إضافة».',
    android: '🤖 <b>Android</b>\nفي Telegram:\n1. اضغط على ⋮ (النقاط الثلاث) في أعلى يمين اللعبة.\n2. اختر Add to Home Screen (إضافة إلى الشاشة الرئيسية) وأكّد.\n3. أو استخدم زر «إضافة إلى الشاشة الرئيسية» داخل التطبيق.\nفي Chrome:\nالقائمة ⋮ ← «إضافة إلى الشاشة الرئيسية» / «تثبيت التطبيق» ← «إضافة».\n💡 إذا لم تظهر الأيقونة: اسمح لتطبيق Telegram بإنشاء الاختصارات والأدوات المصغّرة في إعدادات الهاتف ثم تحقق من الشاشة الرئيسية.',
    desktop: '💻 <b>الكمبيوتر (Windows / macOS / Linux)</b>\nأيقونة الشاشة الرئيسية مطلوبة على الهاتف فقط. على الكمبيوتر افتح اللعبة بنقرة واحدة من محادثتك المثبّتة مع @pushupbattleapp_bot (زر القائمة في البوت) أو أضف الصفحة إلى المفضلة: Ctrl+D أو ⌘+D.',
    outro: 'ضع اللعبة على شاشتك الرئيسية للحفاظ على سلسلة أيامك المتتالية وعدم تفويت أي مبارزة!',
    openBtn: '⚔️ فتح Pushup Battle',
  },
};

export function homeGuideMessage(
  locale: GuideLocale,
  platform: unknown,
  appUrl: string,
): { text: string; keyboard: Array<Array<Record<string, unknown>>> } {
  const copy = HOME_GUIDE_COPY[locale] || HOME_GUIDE_COPY.ru;
  const p = String(platform || '').toLowerCase();
  const blocks = { ios: copy.ios, android: copy.android, desktop: copy.desktop };
  const order: Array<keyof typeof blocks> = p.startsWith('android')
    ? ['android', 'ios', 'desktop']
    : (p.startsWith('ios') || p.startsWith('iphone'))
      ? ['ios', 'android', 'desktop']
      : ['desktop', 'ios', 'android'];
  const text = [
    `${copy.title}\n${copy.intro}`,
    ...order.map((k) => blocks[k]),
    copy.outro,
  ].join('\n\n');
  return {
    text,
    keyboard: [[{ text: copy.openBtn, web_app: { url: appUrl } }]],
  };
}
