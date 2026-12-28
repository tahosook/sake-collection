/// <reference types="vite/client" />
import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';
import { purgeLegacyGeminiApiKeyStorage } from './storage/geminiSettingsStorage';

// 旧 BYOK 方式で端末 localStorage に残留している平文 API キーを起動時に自動消去
purgeLegacyGeminiApiKeyStorage();

const rootElement = document.getElementById('root');
if (rootElement) {
  ReactDOM.createRoot(rootElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
}

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch(() => {
      // Service Worker 登録失敗時もローカル機能（IndexedDB 閲覧等）は継続利用可能とする
    });
  });
}
