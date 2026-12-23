import React from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import App from './App';
import { StoreProvider } from './lib/store';
import { initTelegram } from './lib/telegram';

initTelegram();

createRoot(document.getElementById('root')!).render(
  <StoreProvider>
    <App />
  </StoreProvider>
);
