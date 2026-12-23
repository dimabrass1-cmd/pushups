import React from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import './lib/locales';
import App from './App';
import { StoreProvider } from './lib/store';
import { I18nProvider } from './lib/i18n';
import { initTelegram } from './lib/telegram';

initTelegram();

createRoot(document.getElementById('root')!).render(
  <I18nProvider>
    <StoreProvider>
      <App />
    </StoreProvider>
  </I18nProvider>
);
