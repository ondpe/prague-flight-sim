import type { AtcSnapshot, AtcSystem } from '../nav/atc';
import { makeFloatingPanel } from './floatingPanel';

export interface AtcPanelCallbacks {
  onConfirm: () => void;
  onRequestVectors: () => void;
}

/**
 * Compact floating COM1 Radio & ATC text panel (bottom-left).
 * - Shows tuned frequency & station name, last messages, and one-click [T] confirm/tune button.
 * - Can be collapsed into a tiny frequency pill at any time.
 */
export class AtcPanel {
  private readonly el: HTMLElement;
  private readonly freqEl: HTMLElement;
  private readonly stationEl: HTMLElement;
  private readonly logEl: HTMLElement;
  private readonly btnConfirm: HTMLButtonElement;
  private readonly btnReq: HTMLButtonElement;
  private readonly btnToggle: HTMLButtonElement;
  private readonly bodyEl: HTMLElement;

  private readonly atc: AtcSystem;
  private readonly cb: AtcPanelCallbacks;
  private collapsed = false;

  constructor(atc: AtcSystem, callbacks: AtcPanelCallbacks) {
    this.atc = atc;
    this.cb = callbacks;

    document.getElementById('atc-panel')?.remove();
    this.el = document.createElement('div');
    this.el.id = 'atc-panel';
    this.el.className = 'atc-panel';
    this.el.innerHTML = `
      <div class="atc-head">
        <span class="atc-tag">COM1</span>
        <span id="atc-freq" class="atc-freq">118.105</span>
        <span id="atc-station" class="atc-station">Praha Věž</span>
        <button id="atc-req-btn" type="button" class="bar-btn atc-mini-btn" title="Vyžádat vektorování od ATC">Vec</button>
        <button id="atc-collapse-btn" type="button" class="bar-btn atc-mini-btn" title="Sbalit / rozbalit rádio">▾</button>
      </div>
      <div id="atc-body" class="atc-body">
        <div id="atc-log" class="atc-log"></div>
        <button id="atc-confirm-btn" type="button" class="bar-btn atc-confirm-btn hidden" title="Potvrdit pokyn ATC [T]"></button>
      </div>
    `;
    document.body.appendChild(this.el);

    this.freqEl = this.el.querySelector('#atc-freq') as HTMLElement;
    this.stationEl = this.el.querySelector('#atc-station') as HTMLElement;
    this.logEl = this.el.querySelector('#atc-log') as HTMLElement;
    this.btnConfirm = this.el.querySelector('#atc-confirm-btn') as HTMLButtonElement;
    this.btnReq = this.el.querySelector('#atc-req-btn') as HTMLButtonElement;
    this.btnToggle = this.el.querySelector('#atc-collapse-btn') as HTMLButtonElement;
    this.bodyEl = this.el.querySelector('#atc-body') as HTMLElement;

    this.btnConfirm.addEventListener('click', () => {
      this.btnConfirm.blur();
      this.cb.onConfirm();
    });
    this.btnReq.addEventListener('click', () => {
      this.btnReq.blur();
      this.cb.onRequestVectors();
    });
    this.btnToggle.addEventListener('click', () => {
      this.btnToggle.blur();
      this.collapsed = !this.collapsed;
      this.bodyEl.classList.toggle('hidden', this.collapsed);
      this.btnToggle.textContent = this.collapsed ? '▸' : '▾';
    });

    const headEl = this.el.querySelector('.atc-head') as HTMLElement;
    makeFloatingPanel({
      id: 'atc-panel',
      el: this.el,
      dragHandle: headEl,
      resizeMode: 'box',
      minWidth: 250,
      maxWidth: 640,
      minHeight: 74,
      maxHeight: 520,
    });

    this.render(this.atc.getSnapshot());
  }

  sync(): void {
    if (!this.atc.consumeDirty()) return;
    this.render(this.atc.getSnapshot());
  }

  private render(snap: AtcSnapshot): void {
    this.freqEl.textContent = snap.freq;
    this.stationEl.textContent = snap.station;

    const recent = snap.messages.slice(-4);
    this.logEl.innerHTML = recent
      .map((m) => {
        const cls = m.sender === 'atc' ? 'atc-msg-atc' : m.sender === 'pilot' ? 'atc-msg-pilot' : 'atc-msg-sys';
        const prefix = m.sender === 'pilot' ? '▶ ' : '';
        return `<div class="atc-msg ${cls}">${prefix}${m.text}</div>`;
      })
      .join('');
    this.logEl.scrollTop = this.logEl.scrollHeight;

    if (snap.pending) {
      const hasAp =
        snap.pending.apHeadingDeg !== undefined ||
        snap.pending.apAltitudeFt !== undefined ||
        snap.pending.apSpeedKt !== undefined ||
        Boolean(snap.pending.apArmIls);
      this.btnConfirm.textContent = `[T] ${snap.pending.buttonLabel}${hasAp ? ' → AP' : ''}`;
      this.btnConfirm.classList.remove('hidden');
      this.btnConfirm.classList.toggle('freq', snap.pending.kind === 'freq');
      // Auto-expand briefly when ATC issues a frequency handoff so pilot sees it
      if (this.collapsed && snap.pending.kind === 'freq') {
        this.collapsed = false;
        this.bodyEl.classList.remove('hidden');
        this.btnToggle.textContent = '▾';
      }
    } else {
      this.btnConfirm.classList.add('hidden');
    }
  }
}
