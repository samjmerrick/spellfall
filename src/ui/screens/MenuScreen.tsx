import { getHero } from '../../run';
import { useApp } from '../app';
import { currentIosEnv, shouldShowIosTip } from '../ios';
import { useRun } from '../runStore';

export function MenuScreen() {
  const go = useApp((s) => s.go);
  const profile = useApp((s) => s.profile);
  const fellBack = useApp((s) => s.fellBack);
  const notice = useApp((s) => s.notice);
  const active = profile.activeRun;
  const resume = useRun((s) => s.resume);
  const runError = useRun((s) => s.error);
  const dismissIosTip = useApp((s) => s.dismissIosTip);
  const showTip = shouldShowIosTip(currentIosEnv(), profile.iosTipSeen);
  return (
    <main className={`menu${showTip ? ' menu--tip' : ''}`} aria-label="Main menu">
      <header className="menu__header">
        <img
          className="menu__logo"
          src={`${import.meta.env.BASE_URL}icon.svg`}
          alt=""
          width="96"
          height="96"
        />
        <div className="menu__factions" aria-hidden="true">
          {['ember', 'tide', 'grove', 'bastion', 'dusk'].map((f) => (
            <span key={f} className={`faction-${f}`} />
          ))}
        </div>
        <h1>Spellfall</h1>
        <p>Pick your targets. Answer every spell.</p>
      </header>
      {fellBack && (
        <p className="notice" role="status">
          Your latest save was damaged, so the previous one was loaded.
        </p>
      )}
      {notice && (
        <p className="notice" role="status" data-testid="save-notice">
          {notice}
        </p>
      )}
      {runError && !active && (
        <p className="notice" role="status">
          {runError}
        </p>
      )}
      <nav className="menu__nav">
        {active ? (
          <button type="button" className="primary" onClick={resume}>
            Continue run · {getHero(active.config.heroId).name}
          </button>
        ) : (
          <button type="button" className="primary" onClick={() => go('runStart')}>
            New run
          </button>
        )}
        <button
          type="button"
          className={active ? 'secondary' : 'primary primary--alt'}
          onClick={() => go('quickplay')}
        >
          Quick Play
        </button>
        <div className="menu__grid">
          <button type="button" className="secondary" onClick={() => go('decks')}>
            Decks
          </button>
          <button type="button" className="secondary" onClick={() => go('collection')}>
            Collection
          </button>
          <button type="button" className="secondary" onClick={() => go('stats')}>
            Stats
          </button>
          <button type="button" className="secondary" onClick={() => go('settings')}>
            Settings
          </button>
        </div>
      </nav>
      {showTip && (
        <aside className="ios-tip" data-testid="ios-tip" aria-label="Install tip">
          <p>
            Install Spellfall: tap Share, then Add to Home Screen. This keeps your save safe from
            Safari&apos;s data clearing.
          </p>
          <button type="button" className="primary" onClick={dismissIosTip}>
            Got it
          </button>
        </aside>
      )}
    </main>
  );
}
