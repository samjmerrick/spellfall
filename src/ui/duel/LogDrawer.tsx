import { useLayoutEffect, useRef } from 'react';
import { HUMAN, useDuel } from './store';

/** The match log, over the board until closed: a sheet on phones, a side panel on desktop. */
export function LogDrawer({ onClose }: { onClose(): void }) {
  const log = useDuel((s) => s.log);
  const list = useRef<HTMLOListElement>(null);
  // Newest at the bottom, and in view.
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [log]);
  return (
    <div className="log-scrim" onClick={onClose}>
      <aside className="log" role="dialog" aria-label="Match log" onClick={(e) => e.stopPropagation()}>
        <header className="log__header">
          <h2>Match log</h2>
          <button type="button" className="icon-button" aria-label="Close match log" onClick={onClose}>
            ✕
          </button>
        </header>
        <ol className="log__lines" ref={list}>
          {log.map((l, i) => (
            <li
              key={i}
              className={l.side === null ? 'log__turn' : l.side === HUMAN ? 'log__you' : 'log__them'}
            >
              {l.text}
            </li>
          ))}
          {log.length === 0 && <li className="log__turn">Nothing has happened yet</li>}
        </ol>
      </aside>
    </div>
  );
}
