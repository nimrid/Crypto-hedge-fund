import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// Prevent synchronous Chromium ResizeObserver layout feedback loops
// triggered by Recharts ResponsiveContainer and React Flow inside CSS grids.
if (typeof window !== 'undefined' && typeof window.ResizeObserver !== 'undefined') {
  const NativeResizeObserver = window.ResizeObserver;
  window.ResizeObserver = class FrameScheduledResizeObserver extends NativeResizeObserver {
    constructor(callback: ResizeObserverCallback) {
      super((entries, observer) => {
        window.requestAnimationFrame(() => {
          callback(entries, observer);
        });
      });
    }
  };

  window.addEventListener(
    'error',
    (event) => {
      const msg = event?.message ?? '';
      if (
        msg.includes('ResizeObserver loop completed with undelivered notifications') ||
        msg.includes('ResizeObserver loop limit exceeded')
      ) {
        event.stopImmediatePropagation();
        event.preventDefault();
      }
    },
    true,
  );
}

createRoot(document.getElementById('root')!).render(<App />);
