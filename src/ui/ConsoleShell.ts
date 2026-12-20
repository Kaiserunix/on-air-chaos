import './console.css';
import { onLangChange, t, toggleLang } from '../engine/i18n';
import type {
  ActHudInfo,
  ActId,
  ActModule,
  ActSnapshot,
  ActionDir,
  AssetBundle,
  AvatarStyle,
  GameMode,
  HoldDir,
  SeatMeta,
  ShellCallbacks,
  ShowSnapshot,
} from '../engine/types';
import { ASSET_FILES } from '../engine/assets';
import { QUICK_CHATS, RULE_CARDS, RULE_SKIP_READY_MS, ZOOM_OUT_MS } from '../engine/director';
import { CrtOverlayRenderer } from './crtOverlay';
import { ResultModal } from './ResultModal';

const MAIN_PIXEL_LIMIT = 1_350_000;
const MINI_INTERVAL_MS = 110;

const DIRECTIVES: Record<ActId, string> = {
  get 1() { return t('变大，别挤爆!', "Puff Big, Don't Pop!"); },
  get 2() { return t('灭蜡烛，保假发!', 'Blow Candles, Save Wig!'); },
  get 3() { return t('稳住皇上×2!', 'Save The Emperor ×2!'); },
};

function plusBadge(verb: string): string {
  return verb.includes('+') ? verb : `+ ${verb}`;
}

function guideActs() {
  return [
    {
      id: 1, number: '①', icon: '🐡', step: t('变大抢镜', 'Puff Up'), title: t('河豚毕业照', 'Puffer Class Photo'),
      rule: t('按 + 鼓大脸抢高分，按 − 缩回救场；快门时相框挤爆，最胖的人 0 分糊玻璃！', 'Tap + to puff big for points, − to shrink! Overfill the frame and the biggest fish gets 0 pts!'),
      art: ['act1_bg', 'puffer_body', 'puffer_face_normal', 'grad_hat'],
    },
    {
      id: 2, number: '②', icon: '🎂', step: t('合力灭烛', 'Blow Out'), title: t('爷爷吹蜡烛 (3D)', "Grandpa's 3D Candles"),
      rule: t('长按 + 合力吹灭 5 根蜡烛，盯紧 3D 假发！吹飞假发时最猛者 0 分，收气者拿保底分！', 'Hold + to blow out 5 candles — watch his 3D wig! Blow it off and the hardest blower scores 0!'),
      art: ['act2_bg', 'grandpa_shock', 'grandpa_wig', 'birthday_cake'],
    },
    {
      id: 3, number: '③', icon: '👑', step: t('稳住皇上', 'Balance!'), title: t('抬皇上龙轿 (×2 终局)', 'Royal Palanquin (×2)'),
      rule: t('全员长按或连点 − 左扶 / + 右扶稳住轿身！稳在绿区拿 ×2 高分，抢路边金元宝 +60，别甩飞皇上！', 'Hold or tap − Left / + Right to balance the sedan! Stay green for ×2 pts & grab +60 Gold!'),
      art: ['act3_bg', 'sedan_chair', 'emperor', 'emperor_crown'],
    },
  ] as const;
}

function vuMeter(channel: 'L' | 'R'): string {
  // Dial and pointer share a pivot in SVG coordinates.
  const ticks = Array.from({ length: 21 }, (_, i) =>
    `<path transform="rotate(${i * 5 - 50} 40 42)" d="M40 14v${i % 5 ? 3 : 6}"
      stroke="${i < 15 ? '#3a1d0d' : '#be1c0b'}" stroke-width="${i % 5 ? 0.85 : 1.6}"/>`
  ).join('');
  return `<div class="vu-meter-box vu-${channel.toLowerCase()}" aria-hidden="true">
    <svg class="vu-svg" viewBox="0 0 80 46">
      <path d="M17 22.7A30 30 0 0 1 52.7 14.8" stroke="#391f10" stroke-width="1.5" fill="none"/>
      <path d="M52.7 14.8A30 30 0 0 1 63 22.7" stroke="#cd1d0c" stroke-width="3" fill="none"/>
      ${ticks}
      <g font-size="6.5" font-family="Arial" font-weight="900" fill="#361806" text-anchor="middle">
        <text x="11" y="21">-20</text><text x="25" y="12">-7</text><text x="40" y="9">-3</text>
        <text x="55" y="12" fill="#ab1507">0</text><text x="69" y="21" fill="#ab1507">+3</text>
        <text x="40" y="31" font-size="8">VU</text>
      </g>
      <line class="vu-needle vu-needle-${channel.toLowerCase()}" x1="40" y1="42" x2="40" y2="10" stroke="#1a110a" stroke-width="1.6" stroke-linecap="round"/>
      <circle cx="40" cy="42" r="4" fill="#2b211a" stroke="#77512a"/>
      <path d="M1 1H79Q62 4 45 15T1 25Z" fill="#fff" opacity=".23"/>
    </svg>
    <span class="vu-cap">VU-${channel}</span>
  </div>`;
}

const HAT_EMOJI_MAP: Record<AvatarStyle['hatId'], string> = {
  grad: '🎓',
  crown: '👑',
  party: '🎉',
  headband: '🔥',
};

const GLASSES_EMOJI_MAP: Record<AvatarStyle['glassesId'], string> = {
  none: '',
  round: '👓',
  shades: '🕶',
  spiral: '🌀',
};

type PopoverTab = 'studio' | 'room' | 'avatar' | 'mode';

interface MiniSlotCache {
  camId: ActId | 0;
  renderedHighlightRef: ActSnapshot | undefined;
  renderedAssetCount: number;
}

interface CanvasSize {
  w: number;
  h: number;
  scaleX: number;
  scaleY: number;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export class ConsoleShell {
  private readonly root: HTMLElement;
  private readonly acts: Record<ActId, ActModule>;
  private readonly callbacks: ShellCallbacks;
  private readonly crt: CrtOverlayRenderer;
  private readonly resultModal: ResultModal;

  private readonly shellEl: HTMLDivElement;
  private readonly mainBezel: HTMLElement;
  private readonly mainCanvas: HTMLCanvasElement;
  private readonly mainCtx: CanvasRenderingContext2D | null;
  private readonly miniCanvases: [HTMLCanvasElement, HTMLCanvasElement];
  private readonly miniCtxs: [CanvasRenderingContext2D | null, CanvasRenderingContext2D | null];
  private readonly miniCamLabels: [HTMLElement, HTMLElement];
  private readonly miniTimeLabels: [HTMLElement, HTMLElement];
  private readonly miniBezels: [HTMLElement, HTMLElement];
  private readonly camBadgeEl: HTMLElement;
  private readonly actTitleEl: HTMLElement;
  private readonly clockEl: HTMLElement;
  private readonly roomBtn: HTMLButtonElement;
  private readonly gearBtn: HTMLButtonElement;
  private readonly ruleCardEl: HTMLButtonElement;
  private readonly arcadeGuide: HTMLElement;
  private readonly arcadeGuideText: HTMLElement;
  private readonly guideDialog: HTMLDialogElement;
  private readonly chatTrigger: HTMLButtonElement;

  // Control deck refs
  private readonly guestStripEl: HTMLDivElement;
  private readonly danmakuBarEl: HTMLDivElement;
  private readonly danmakuBtns: HTMLButtonElement[];
  private readonly minusBtn: HTMLButtonElement;
  private readonly plusBtn: HTMLButtonElement;
  private readonly minusLabelEl: HTMLElement;
  private readonly plusLabelEl: HTMLElement;
  private readonly onAirLampEl: HTMLElement;
  private readonly vuNeedleLeft: SVGLineElement;
  private readonly vuNeedleRight: SVGLineElement;
  private readonly camCheckItems: Record<ActId, HTMLElement>;

  // Popover refs
  private readonly popoverEl: HTMLDivElement;
  private readonly popoverTabs: Record<PopoverTab, HTMLButtonElement>;
  private readonly popoverPanels: Record<PopoverTab, HTMLDivElement>;
  private readonly popoverRoomCodeEl: HTMLElement;
  private readonly popoverNetPillEl: HTMLElement;
  private readonly popoverCopyBtn: HTMLButtonElement;
  private readonly popoverDualBtn: HTMLButtonElement;
  private readonly popoverJoinInput: HTMLInputElement;
  private readonly popoverJoinBtn: HTMLButtonElement;
  private readonly popoverJoinStatusEl: HTMLElement;
  private readonly avatarColorRow: HTMLDivElement;
  private readonly avatarHatRow: HTMLDivElement;
  private readonly avatarGlassesRow: HTMLDivElement;
  private readonly avatarBadgeRow: HTMLDivElement;
  private readonly modeListEl: HTMLDivElement;
  private readonly toastEl: HTMLDivElement;

  // Runtime state
  private resizeObserver: ResizeObserver | null = null;
  private lastSnapshot: ShowSnapshot | null = null;
  private lastSeatsSig = '';
  private lastRoomCode = '';
  private lastMuted: boolean | null = null;
  private lastGuideDir: HoldDir = 0;
  private lastGuideHint = '';
  private lastAvatarSig = '';
  private clockSecAccum = 0;

  private miniCache: [MiniSlotCache, MiniSlotCache] = [
    { camId: 0, renderedHighlightRef: undefined, renderedAssetCount: -1 },
    { camId: 0, renderedHighlightRef: undefined, renderedAssetCount: -1 },
  ];
  private lastMiniRenderMs = -Infinity;

  private buttonFlashTimers: Record<ActionDir, number | null> = { '-1': null, '1': null };
  private vuVisible = false;
  private vuAngleL = NaN;
  private vuAngleR = NaN;
  private lastVuRatio = 0;
  private vuWaveUntil = 0;
  private vuLevelL = 0.25;
  private vuLevelR = 0.22;
  private vuKick = 0;
  private lastVuKickMs = 0;
  private popoverOpen = false;
  private activePopoverTab: PopoverTab = 'room';
  private toastTimer: number | null = null;
  private readonly listeners = new AbortController();
  // Insertion order gives priority to the most recent press, including key aliases.
  private readonly holds = new Map<number | string, ActionDir>();
  private focused = false;
  private sizeDirty = true;
  private copyTimer: number | undefined;
  private readonly unsubscribeLang: () => void;
  private joinMessage = () => '';
  private toastMessage = () => '';

  constructor(root: HTMLElement, acts: Record<ActId, ActModule>, callbacks: ShellCallbacks) {
    this.root = root;
    this.acts = acts;
    this.callbacks = callbacks;
    this.crt = new CrtOverlayRenderer();

    this.root.innerHTML = '';

    this.shellEl = document.createElement('div');
    this.shellEl.className = 'broadcast-console mode-panorama';
    this.shellEl.innerHTML = this.buildMarkup();
    this.root.appendChild(this.shellEl);

    // Query canvases
    this.mainBezel = this.q('.main-monitor-bezel');
    this.mainCanvas = this.q<HTMLCanvasElement>('.main-crt-canvas');
    this.mainCtx = this.mainCanvas.getContext('2d', { alpha: false });
    const miniA = this.q<HTMLCanvasElement>('.mini-crt-canvas[data-slot="0"]');
    const miniB = this.q<HTMLCanvasElement>('.mini-crt-canvas[data-slot="1"]');
    this.miniCanvases = [miniA, miniB];
    this.miniCtxs = [
      miniA.getContext('2d', { alpha: false }),
      miniB.getContext('2d', { alpha: false }),
    ];
    this.miniCamLabels = [
      this.q<HTMLElement>('.mini-cam-label[data-slot="0"]'),
      this.q<HTMLElement>('.mini-cam-label[data-slot="1"]'),
    ];
    this.miniTimeLabels = [
      this.q<HTMLElement>('.mini-time-label[data-slot="0"]'),
      this.q<HTMLElement>('.mini-time-label[data-slot="1"]'),
    ];
    this.miniBezels = [
      this.q<HTMLElement>('.mini-monitor-bezel[data-slot="0"]'),
      this.q<HTMLElement>('.mini-monitor-bezel[data-slot="1"]'),
    ];

    this.camBadgeEl = this.q('.hud-cam-badge');
    this.actTitleEl = this.q('.hud-act-title');
    this.clockEl = this.q('.show-clock');
    this.roomBtn = this.q('.room-btn');
    this.gearBtn = this.q('.gear-btn');
    this.ruleCardEl = this.q('.rule-card');
    this.arcadeGuide = this.q('.arcade-guide');
    this.arcadeGuideText = this.q('.arcade-guide span');
    this.guideDialog = this.q('.guide-dialog');
    this.chatTrigger = this.q('.chat-trigger');

    // Control deck
    this.guestStripEl = this.q<HTMLDivElement>('.guest-strip');
    this.danmakuBarEl = this.q<HTMLDivElement>('.danmaku-bar');
    this.danmakuBtns = Array.from(
      this.danmakuBarEl.querySelectorAll<HTMLButtonElement>('.danmaku-pill')
    );
    this.minusBtn = this.q<HTMLButtonElement>('.arcade-btn.btn-minus');
    this.plusBtn = this.q<HTMLButtonElement>('.arcade-btn.btn-plus');
    this.minusLabelEl = this.q<HTMLElement>('.btn-minus .arcade-verb');
    this.plusLabelEl = this.q<HTMLElement>('.btn-plus .arcade-verb');
    this.onAirLampEl = this.q<HTMLElement>('.on-air-lamp');
    this.vuNeedleLeft = this.q<SVGLineElement>('.vu-needle-l');
    this.vuNeedleRight = this.q<SVGLineElement>('.vu-needle-r');
    this.camCheckItems = {
      1: this.q<HTMLElement>('.cam-check-item[data-cam="1"]'),
      2: this.q<HTMLElement>('.cam-check-item[data-cam="2"]'),
      3: this.q<HTMLElement>('.cam-check-item[data-cam="3"]'),
    };

    // Popover
    this.popoverEl = this.q<HTMLDivElement>('.studio-popover');
    this.popoverTabs = {
      studio: this.q('.pop-tab[data-tab="studio"]'),
      room: this.q<HTMLButtonElement>('.pop-tab[data-tab="room"]'),
      avatar: this.q<HTMLButtonElement>('.pop-tab[data-tab="avatar"]'),
      mode: this.q<HTMLButtonElement>('.pop-tab[data-tab="mode"]'),
    };
    this.popoverPanels = {
      studio: this.q('.pop-panel[data-panel="studio"]'),
      room: this.q<HTMLDivElement>('.pop-panel[data-panel="room"]'),
      avatar: this.q<HTMLDivElement>('.pop-panel[data-panel="avatar"]'),
      mode: this.q<HTMLDivElement>('.pop-panel[data-panel="mode"]'),
    };
    this.popoverRoomCodeEl = this.q<HTMLElement>('.pop-room-code-big');
    this.popoverNetPillEl = this.q<HTMLElement>('.pop-net-pill');
    this.popoverCopyBtn = this.q<HTMLButtonElement>('.pop-copy-btn');
    this.popoverDualBtn = this.q<HTMLButtonElement>('.pop-dual-btn');
    this.popoverJoinInput = this.q<HTMLInputElement>('.pop-join-input');
    this.popoverJoinBtn = this.q<HTMLButtonElement>('.pop-join-btn');
    this.popoverJoinStatusEl = this.q<HTMLElement>('.pop-join-status');
    this.avatarColorRow = this.q<HTMLDivElement>('.av-color-row');
    this.avatarHatRow = this.q<HTMLDivElement>('.av-hat-row');
    this.avatarGlassesRow = this.q<HTMLDivElement>('.av-glasses-row');
    this.avatarBadgeRow = this.q<HTMLDivElement>('.av-badge-row');
    this.modeListEl = this.q<HTMLDivElement>('.pop-mode-list');
    this.toastEl = this.q<HTMLDivElement>('.console-toast');

    // Mount ResultModal inside console shell
    this.resultModal = new ResultModal(this.shellEl, this.acts, this.callbacks, this.crt);

    this.syncLanguage();
    this.unsubscribeLang = onLangChange(() => this.syncLanguage());
    this.bindEvents();
    this.setupResizeObserver();
  }

  private q<T extends Element>(selector: string): T {
    const el = this.shellEl.querySelector<T>(selector);
    if (!el) throw new Error(`ConsoleShell missing element: ${selector}`);
    return el;
  }

  private buildMarkup(): string {
    return `
      <header class="main-crt-hud">
        <div class="hud-left-cluster">
          <span class="hud-live-tag">● LIVE</span>
          <span class="hud-cam-badge">CAM 1</span>
          <span class="show-dots"><i></i><i></i><i></i></span>
          <span class="hud-act-title"></span>
        </div>
        <time class="show-clock">60s</time>
        <div class="hud-tools">
          <button type="button" class="room-btn" aria-live="polite">ROOM ----</button>
          <button type="button" data-action="toggle-lang"></button>
          <button type="button" class="gear-btn" aria-expanded="false">⚙</button>
        </div>
      </header>

      <!-- CRT Monitor Wall -->
      <main class="monitor-wall">
        <!-- Main Hero CRT Monitor -->
        <section class="main-monitor-bezel">
          <span class="rivet r-tl"></span>
          <span class="rivet r-tr"></span>
          <span class="rivet r-bl"></span>
          <span class="rivet r-br"></span>
          <div class="crt-screen-cavity main-cavity">
            <canvas class="main-crt-canvas"></canvas>

            <div class="camera-bug"><span class="hud-live-tag">● LIVE</span><span class="camera-name"></span></div>
            <button type="button" class="rule-card" hidden disabled>
              <span class="rule-print">
                <span class="rule-tags">
                  <b class="rule-cam"></b><b class="rule-self"></b><strong class="final-badge"></strong>
                </span>
                <strong class="rule-headline"></strong>
                <span class="rule-subline"></span>
                <span class="rule-keys"><kbd class="rule-minus"></kbd><kbd class="rule-plus"></kbd></span>
                <span class="rule-hint"></span>
                <span class="rule-time" aria-hidden="true"><span class="rule-time-fill"></span></span>
              </span>
            </button>
          </div>
        </section>

        <!-- Dual Secondary Preview / Replay CRT Monitors -->
        <aside class="side-monitors">
          <div class="mini-monitor-bezel" data-slot="0">
            <span class="rivet r-tl"></span>
            <span class="rivet r-tr"></span>
            <span class="rivet r-bl"></span>
            <span class="rivet r-br"></span>
            <div class="crt-screen-cavity mini-cavity">
              <canvas class="mini-crt-canvas" data-slot="0"></canvas>
              <div class="mini-hud-row">
                <span class="mini-cam-label" data-slot="0">STUDIO CAM 2</span>
                <span class="mini-time-label" data-slot="0">23:47:18</span>
              </div>
            </div>
          </div>

          <div class="mini-monitor-bezel" data-slot="1">
            <span class="rivet r-tl"></span>
            <span class="rivet r-tr"></span>
            <span class="rivet r-bl"></span>
            <span class="rivet r-br"></span>
            <div class="crt-screen-cavity mini-cavity">
              <canvas class="mini-crt-canvas" data-slot="1"></canvas>
              <div class="mini-hud-row">
                <span class="mini-cam-label" data-slot="1">STUDIO CAM 3</span>
                <span class="mini-time-label" data-slot="1">23:47:26</span>
              </div>
            </div>
          </div>
        </aside>
      </main>

      <!-- Studio control deck -->
      <section class="control-deck">
        <div class="deck-hardware-left">
          <div class="station-plaque">
            <div class="plaque-logo">OTV <span class="plaque-slashes">///</span></div>
            <div class="plaque-sub"></div>
          </div>
          <div class="tape-note-left"></div>
        </div>
        ${vuMeter('L')}
        <div class="deck-center">
          <div class="arcade-housing">
            <span class="arcade-guide" role="status" data-dir="0" hidden><span></span></span>

            <button type="button" class="arcade-btn btn-minus" aria-keyshortcuts="A ArrowLeft">
              <span class="arcade-collar">
                <span class="arcade-cap">
                  <span class="arcade-glyph">−</span>
                  <span class="arcade-verb"></span>
                  <span class="arcade-key-hint">A / ←</span>
                </span>
              </span>
            </button>

            <button type="button" class="arcade-btn btn-plus" aria-keyshortcuts="D ArrowRight">
              <span class="arcade-collar">
                <span class="arcade-cap">
                  <span class="arcade-hold" hidden></span>
                  <span class="arcade-glyph">+</span>
                  <span class="arcade-verb"></span>
                  <span class="arcade-key-hint">D / →</span>
                </span>
              </span>
            </button>
          </div>
        </div>
        ${vuMeter('R')}
        <div class="deck-hardware-right">
          <div class="on-air-lamp">
            <div class="on-air-lens">ON AIR</div>
          </div>
          <div class="tally-leds" aria-hidden="true">
            ${['y', 'y', 'g', 'c', 'r', 'g', 'c', 'y', 'r', 'g', 'y', 'r'].map(
              (color) => `<span class="led-sq led-${color}"></span>`
            ).join('')}
          </div>
          <div class="cam-checklist-tape">
            <div class="cam-check-item is-active" data-cam="1"><span class="cc-dot"></span>CAM 1 <span class="cc-mark"></span></div>
            <div class="cam-check-item" data-cam="2"><span class="cc-dot"></span>CAM 2 <span class="cc-mark"></span></div>
            <div class="cam-check-item" data-cam="3"><span class="cc-dot"></span>CAM 3 <span class="cc-mark"></span></div>
          </div>
        </div>
        <div class="quick-chat">
          <button type="button" class="chat-trigger" aria-expanded="false">💬</button>
          <div class="danmaku-bar" hidden>
            ${QUICK_CHATS[1].map((text, i) => `
              <button type="button" class="danmaku-pill" data-idx="${i}">
                <span class="dm-key">${i + 1}</span><span class="dm-txt">${text}</span>
              </button>`).join('')}
          </div>
        </div>
      </section>

      <section class="lobby-card" aria-labelledby="show-title" hidden>
        <div class="title-badge"></div>
        <h1 id="show-title"></h1>
        <p></p>
        <ol class="lobby-steps"></ol>
        <div class="lobby-actions">
          <button class="start-show" type="button"></button>
          <button class="friend-room" type="button" data-open="room"></button>
        </div>
        <nav class="lobby-links">
          <button type="button" data-guide aria-haspopup="dialog"></button>·
          <button type="button" data-leaderboard></button>·
          <button type="button" data-open="avatar"></button>·
          <button type="button" data-mute></button>
          <button type="button" data-action="toggle-lang"></button>
        </nav>
      </section>

      <dialog class="guide-dialog" aria-labelledby="guide-title">
        <div class="guide-sheet">
          <header>
            <span class="hud-live-tag">● ON AIR</span>
            <h2 id="guide-title"></h2>
            <span class="guide-tip"></span>
            <button type="button" data-action="toggle-lang"></button>
            <button type="button" class="guide-close" autofocus>×</button>
          </header>
          <div class="guide-acts"></div>
          <button type="button" class="guide-confirm"></button>
        </div>
      </dialog>

      <!-- Non-Blocking Broadcast Control Popover -->
      <div class="studio-popover" role="dialog" aria-hidden="true">
        <div class="pop-header">
          <div class="pop-tabs">
            <button type="button" class="pop-tab" data-tab="studio"></button>
            <button type="button" class="pop-tab" data-tab="room"></button>
            <button type="button" class="pop-tab" data-tab="avatar"></button>
            <button type="button" class="pop-tab" data-tab="mode"></button>
          </div>
          <button type="button" data-action="toggle-lang"></button>
          <button type="button" class="pop-close-btn">✕</button>
        </div>

        <div class="pop-panel" data-panel="studio">
          <div class="studio-menu">
            <button type="button" class="pop-action-btn" data-guide aria-haspopup="dialog"></button>
            <button type="button" class="pop-action-btn" data-dual></button>
            <button type="button" class="pop-action-btn" data-open="avatar"></button>
            <button type="button" class="pop-action-btn" data-open="mode"></button>
            <button type="button" class="pop-action-btn" data-mute></button>
            <button type="button" class="pop-action-btn" data-leaderboard></button>
            <button type="button" class="pop-action-btn return-lobby"></button>
          </div>
        </div>

        <div class="pop-panel" data-panel="room">
          <div class="pop-room-banner">
            <div>
              <div class="pop-micro-label"></div>
              <div class="pop-room-code-big">----</div>
            </div>
            <span class="pop-net-pill">LOCAL</span>
          </div>
          <div class="guest-strip"></div>
          <div class="pop-btn-row">
            <button type="button" class="pop-action-btn is-primary pop-copy-btn"></button>
            <button type="button" class="pop-action-btn pop-dual-btn"></button>
          </div>
          <div class="pop-join-box">
            <label class="pop-micro-label" for="join-room-input"></label>
            <div class="pop-join-row">
              <input id="join-room-input" class="pop-join-input" type="text" maxlength="8" autocomplete="off" spellcheck="false" />
              <button type="button" class="pop-join-btn"></button>
            </div>
            <div class="pop-join-status"></div>
          </div>
        </div>

        <div class="pop-panel" data-panel="avatar">
          <div class="av-group">
            <div class="pop-micro-label"></div>
            <div class="av-color-row"></div>
          </div>
          <div class="av-group">
            <div class="pop-micro-label"></div>
            <div class="av-hat-row"></div>
          </div>
          <div class="av-group">
            <div class="pop-micro-label"></div>
            <div class="av-glasses-row"></div>
          </div>
          <div class="av-group">
            <div class="pop-micro-label"></div>
            <div class="av-badge-row"></div>
          </div>
        </div>

        <div class="pop-panel" data-panel="mode">
          <div class="pop-micro-label"></div>
          <div class="pop-mode-list"></div>
        </div>
      </div>

      <!-- Transient Toast -->
      <div class="console-toast" role="status" aria-live="polite"></div>
    `;
  }

  private syncLanguage(): void {
    // Keep the live canvases, input, focus, open panels and button listeners intact.
    const label = (selector: string, value: string, attr?: string) => {
      this.shellEl.querySelectorAll(selector).forEach(el => {
        if (attr) el.setAttribute(attr, value);
        else el.textContent = value;
      });
    };
    label('[data-action="toggle-lang"]', t('EN', '中文'));
    label('[data-action="toggle-lang"]', t('切换到英文', 'Switch to Chinese'), 'aria-label');
    label('.final-badge', t('×2 终局', '×2 Finale'));
    label('.rule-hint', t('点击或按键跳过', 'Click or press any key'));
    label('.plaque-sub', t('深夜事故局', 'LATE NIGHT TV'));
    label('.lobby-card p', t('4 人联机 · 2 个按钮 · 60 秒连翻 3 场车', '4 Players · 2 Buttons · 60s of Pure Chaos'));
    label('.friend-room', t('开好友房', 'Party Room'));
    label('[data-guide]', t('怎么玩', 'How To'));
    label('.lobby-links [data-leaderboard]', t('排行榜', 'Ranks'));
    label('[data-open="avatar"]', t('换装', 'Style'));
    label('#guide-title', t('怎么玩', 'HOW TO PLAY'));
    label('.guide-tip', t('跟着亮灯按', 'Follow the lights'));
    label('.pop-tab[data-tab="studio"]', t('导播台', 'Studio'));
    label('.pop-tab[data-tab="room"]', t('好友房', 'Room'));
    label('.pop-tab[data-tab="avatar"]', t('换装', 'Style'));
    label('.pop-tab[data-tab="mode"]', t('模式', 'Mode'));
    label('[data-dual], .pop-dual-btn', t('双窗测联机', '2-Tab Test'));
    label('.studio-menu [data-leaderboard]', t('查看排行榜', 'Leaderboard'));
    label('.return-lobby', t('回到导播台', 'Lobby'));
    label('.pop-room-banner .pop-micro-label', t('当前演播室房间码', 'Room code'));
    label('.pop-copy-btn', t('🔗 复制邀请链接', '🔗 Copy Invite'));
    label('[for="join-room-input"]', t('输入好友房间码加入（4–8 位）', 'Enter a room code (4–8 characters)'));
    label('.pop-join-btn', t('加入演播室', 'Join Room'));
    label('.av-group:nth-child(1) .pop-micro-label', t('嘉宾代表色', 'Color'));
    label('.av-group:nth-child(2) .pop-micro-label', t('头饰', 'Hat'));
    label('.av-group:nth-child(3) .pop-micro-label', t('眼镜特效', 'Glasses'));
    label('.av-group:nth-child(4) .pop-micro-label', t('席位徽章', 'Badge'));
    label('[data-panel="mode"] .pop-micro-label', t('选择模式，立即开播', 'Pick a mode to go live'));
    label('.show-dots', t('节目进度', 'Show progress'), 'aria-label');
    label('.show-clock', t('剩余直播时间', 'Time left'), 'aria-label');
    label('.room-btn', t('复制邀请链接', 'Copy invite link'), 'title');
    label('.gear-btn, .studio-popover', t('导播台设置', 'Studio settings'), 'aria-label');
    label('.gear-btn', t('导播台设置', 'Studio settings'), 'title');
    label('.mini-monitor-bezel', t('副监视器 · 点击切换节目模式', 'Switch show mode'), 'title');
    label('.chat-trigger, .danmaku-bar', t('快捷弹幕', 'Quick chat'), 'aria-label');
    label('.chat-trigger', t('快捷弹幕 (1–4)', 'Quick chat (1–4)'), 'title');
    label('.lobby-steps', t('三场节目', 'Three acts'), 'aria-label');
    label('.lobby-links', t('导播台工具', 'Studio tools'), 'aria-label');
    label('.guide-close', t('关闭玩法说明', 'Close instructions'), 'aria-label');
    label('.studio-popover .pop-close-btn', t('关闭设置', 'Close settings'), 'aria-label');
    label('.guest-strip', t('演播室席位', 'Studio seats'), 'aria-label');
    label('.pop-join-input', t('例如 A1B2', 'e.g. A1B2'), 'placeholder');
    label('.title-badge', t('● ON AIR! — 60s OF DISASTER', '● 60 SECONDS OF DISASTER'));
    label('#show-title', t('《事故直播中！》', 'ON AIR!'), 'aria-label');
    this.q('#show-title').innerHTML = t(
      '<small>《</small>事故<span>直播中！</span><small>》</small>', 'ON <span>AIR!</span>'
    );
    this.q('.start-show').innerHTML = `🎬 ${t('一键开播', 'GO LIVE!')} <span>${t('AI 秒补位', 'Instant AI')}</span>`;
    this.q('.tape-note-left').innerHTML = `${t('真夜中SP!', 'MIDNIGHT SP!')}<br>${t('事故直播中', 'LIVE CHAOS!')}`;
    this.q('[data-open="mode"]').innerHTML =
      `${t('模式切换', 'Mode')}<small>${t('60s 三连 / 单幕', 'Medley / Solo')}</small>`;
    const acts = guideActs();
    this.q('.lobby-steps').innerHTML = acts.map(act => `
      <li><b>${act.number} ${act.icon}</b> <span>${act.step}</span></li>`).join('');
    this.q('.guide-acts').innerHTML = acts.map(act => `
      <article class="guide-act">
        <div class="guide-art" aria-hidden="true">
          ${act.art.map(key => `<img class="art-${key}" src="${ASSET_FILES[key]}" alt="" loading="lazy" draggable="false">`).join('')}
        </div>
        <h3><b class="rule-cam">CAM ${act.id}</b> <span>${act.icon} ${act.title}</span></h3>
        <p>${act.rule}</p>
        <div class="rule-keys">
          <kbd class="rule-minus">− ${RULE_CARDS[act.id].minusVerb}</kbd>
          <kbd class="rule-plus">${plusBadge(RULE_CARDS[act.id].plusVerb)}</kbd>
        </div>
      </article>`).join('');
    this.populateStaticPopoverControls();
    this.popoverJoinStatusEl.textContent = this.joinMessage();
    this.toastEl.textContent = this.toastMessage();
    if (this.roomBtn.classList.contains('is-copied')) {
      this.roomBtn.textContent = this.popoverCopyBtn.textContent = t('已复制!', 'Copied!');
    }

    this.lastMuted = null;
    this.lastSeatsSig = this.lastAvatarSig = this.frozenFrame = '';
    for (const cache of this.miniCache) cache.camId = 0;
    this.lastMiniRenderMs = -Infinity;
    const snapshot = this.lastSnapshot;
    if (!snapshot) return;
    this.syncActChrome(snapshot, this.acts[snapshot.activeAct]);
    this.syncRuleCard(snapshot, false);
    if (!snapshot.isPreview) this.syncMetaUi(snapshot);
  }

  private populateStaticPopoverControls(): void {
    const AVATAR_SWATCHES = [
      { idx: 0, hex: '#FFD84D', name: t('柠檬黄', 'Lemon') },
      { idx: 1, hex: '#FF5E8A', name: t('桃红粉', 'Pink') },
      { idx: 2, hex: '#35D4FF', name: t('青天蓝', 'Sky Blue') },
      { idx: 3, hex: '#4BE38A', name: t('薄荷绿', 'Mint') },
      { idx: 4, hex: '#FF8A3D', name: t('橘子橙', 'Orange') },
      { idx: 5, hex: '#C084FC', name: t('葡萄紫', 'Grape') },
    ];

    const HAT_OPTIONS: Array<{ id: AvatarStyle['hatId']; icon: string; label: string }> = [
      { id: 'grad', icon: '🎓', label: t('学士帽', 'Grad') },
      { id: 'crown', icon: '👑', label: t('小皇冠', 'Crown') },
      { id: 'party', icon: '🎉', label: t('派对帽', 'Party') },
      { id: 'headband', icon: '🔥', label: t('热血带', 'Band') },
    ];

    const GLASSES_OPTIONS: Array<{ id: AvatarStyle['glassesId']; icon: string; label: string }> = [
      { id: 'none', icon: '—', label: t('无', 'None') },
      { id: 'round', icon: '👓', label: t('圆镜', 'Round') },
      { id: 'shades', icon: '🕶', label: t('墨镜', 'Shades') },
      { id: 'spiral', icon: '🌀', label: t('晕眩', 'Dizzy') },
    ];

    const BADGE_OPTIONS: Array<{ id: AvatarStyle['badgeId']; icon: string; label: string }> = [
      { id: 'star', icon: '★', label: t('星', 'Star') },
      { id: 'heart', icon: '♥', label: t('心', 'Heart') },
      { id: 'diamond', icon: '◆', label: t('钻', 'Gem') },
      { id: 'club', icon: '♣', label: t('花', 'Club') },
    ];

    const MODE_OPTIONS: Array<{ id: GameMode; title: string; desc: string }> = [
      { id: 'medley', title: t('📺 60秒三连直播', '📺 60s Medley'), desc: t('CAM 1 → CAM 2 → CAM 3 ×2 终极决战', 'CAM 1 → CAM 2 → CAM 3 ×2 Finale') },
      { id: 'act1', title: t('🐡 单玩 CAM 1', '🐡 CAM 1 Solo'), desc: t('河豚毕业照 · 60秒膨胀互坑特辑', 'Puffer Photo · 60s of Big Egos') },
      { id: 'act2', title: t('🎂 单玩 CAM 2', '🎂 CAM 2 Solo'), desc: t('吹蜡烛别吹爷爷 · 假发保卫战', 'Birthday Bash · Save the Wig!') },
      { id: 'act3', title: t('👑 单玩 CAM 3', '👑 CAM 3 Solo'), desc: t('朕要滑下去了 · 龙轿狂飙护驾', 'Royal Ride · Keep Him Aboard!') },
    ];

    this.avatarColorRow.innerHTML = AVATAR_SWATCHES.map(
      (c) =>
        `<button type="button" class="av-swatch-btn" data-color="${c.idx}" title="${c.name}" aria-label="${c.name}" style="--sw:${c.hex}"></button>`
    ).join('');

    this.avatarHatRow.innerHTML = HAT_OPTIONS.map(
      (h) =>
        `<button type="button" class="av-chip-btn" data-hat="${h.id}">${h.icon} ${h.label}</button>`
    ).join('');

    this.avatarGlassesRow.innerHTML = GLASSES_OPTIONS.map(
      (g) =>
        `<button type="button" class="av-chip-btn" data-glasses="${g.id}">${g.icon} ${g.label}</button>`
    ).join('');

    this.avatarBadgeRow.innerHTML = BADGE_OPTIONS.map(
      (b) =>
        `<button type="button" class="av-chip-btn" data-badge="${b.id}">${b.icon} ${b.label}</button>`
    ).join('');

    this.modeListEl.innerHTML = MODE_OPTIONS.map(
      (m) => `
        <button type="button" class="pop-mode-card" data-mode="${m.id}">
          <span class="pop-mode-title">${m.title}</span>
          <span class="pop-mode-desc">${m.desc}</span>
        </button>
      `
    ).join('');
  }

  private bindEvents(): void {
    const { signal } = this.listeners;
    this.shellEl.addEventListener('click', event => {
      if (event.target instanceof Element && event.target.closest('[data-action="toggle-lang"]')
        && !this.lastSnapshot?.isPreview) toggleLang();
    }, { signal });
    const bindArcade = (btn: HTMLButtonElement, dir: ActionDir) => {
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        if (e.button !== 0) return;
        if (this.lastSnapshot?.phase === 'rule_card') return this.skipRuleCard();
        if (!this.canPlay()) return;
        try {
          btn.setPointerCapture?.(e.pointerId);
        } catch {
          // Window release listeners also cover webviews without pointer capture.
        }
        this.press(e.pointerId, dir);
      });
      btn.addEventListener('lostpointercapture', (e) => this.release(e.pointerId));
      btn.addEventListener('contextmenu', (e) => e.preventDefault());
      // Native keyboard / assistive activation has no pointerdown.
      btn.addEventListener('click', (e) => {
        if (e.detail !== 0) return;
        if (this.lastSnapshot?.phase === 'rule_card') return this.skipRuleCard();
        if (this.canPlay()) this.callbacks.onInput(dir);
      });
    };
    bindArcade(this.minusBtn, -1);
    bindArcade(this.plusBtn, 1);

    window.addEventListener('pointerup', e => this.release(e.pointerId), { capture: true, signal });
    window.addEventListener('pointercancel', e => this.release(e.pointerId), { capture: true, signal });
    window.addEventListener('keydown', e => this.handleKeyDown(e), { signal });
    window.addEventListener('keyup', e => this.release(e.code || e.key.toLowerCase()), { signal });
    window.addEventListener('blur', () => this.clearHolds(), { signal });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.clearHolds();
    }, { signal });
    window.addEventListener('pointerdown', (e) => {
      if (!(e.target instanceof Element)) return;
      if (!e.target.closest('.quick-chat, [data-action="toggle-lang"]')) this.setChatOpen(false);
      if (this.popoverOpen && !e.target.closest('.studio-popover, .gear-btn, [data-action="toggle-lang"], [data-open], .mini-monitor-bezel')) {
        this.setPopoverOpen(false);
      }
    }, { capture: true, signal });

    this.q<HTMLButtonElement>('.start-show').addEventListener('click', () => this.startShow());
    this.ruleCardEl.addEventListener('click', () => this.skipRuleCard());
    this.shellEl.querySelectorAll('[data-guide]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (!this.lastSnapshot || this.lastSnapshot.isPreview || this.guideDialog.open) return;
        if (this.popoverOpen) this.gearBtn.focus({ preventScroll: true });
        this.setPopoverOpen(false);
        this.setChatOpen(false);
        this.clearHolds();
        this.guideDialog.showModal();
        this.q('.guide-acts').scrollTop = 0;
      });
    });
    this.q('.guide-close').addEventListener('click', () => this.guideDialog.close());
    this.guideDialog.addEventListener('click', e => {
      if (e.target === this.guideDialog) this.guideDialog.close();
    });
    this.q('.guide-confirm').addEventListener('click', () => {
      this.guideDialog.close();
      if (this.lastSnapshot?.phase === 'lobby') this.startShow();
    });
    this.chatTrigger.addEventListener('click', () => this.setChatOpen(!!this.danmakuBarEl.hidden));
    this.danmakuBtns.forEach((btn, index) => btn.addEventListener('click', () => this.sendChat(index)));
    this.roomBtn.addEventListener('click', () => void this.handleCopyInvite());
    this.gearBtn.addEventListener('click', () => this.togglePopover('studio'));
    this.shellEl.querySelectorAll<HTMLButtonElement>('[data-open]').forEach(btn => {
      btn.addEventListener('click', () => this.togglePopover(btn.dataset.open as PopoverTab));
    });
    this.shellEl.querySelectorAll('[data-mute]').forEach(btn => {
      btn.addEventListener('click', () => this.callbacks.onToggleMute());
    });
    this.shellEl.querySelectorAll('[data-leaderboard]').forEach(btn => {
      btn.addEventListener('click', () => {
        const snapshot = this.lastSnapshot;
        if (!snapshot || snapshot.isPreview) return;
        this.setPopoverOpen(false);
        this.setChatOpen(false);
        this.clearHolds();
        this.resultModal.openLeaderboard(snapshot);
      });
    });
    this.q<HTMLButtonElement>('.return-lobby').addEventListener('click', () => {
      this.setPopoverOpen(false);
      if (this.lastSnapshot?.phase === 'lobby') return;
      if (!this.lastSnapshot?.isHost) {
        this.showToast(() => t('直播中仅房主可返回导播台', 'Only the host can end the show.'));
        return;
      }
      this.callbacks.onReturnToLobby?.();
    });
    this.q<HTMLButtonElement>('[data-dual]').addEventListener('click', () => this.callbacks.onOpenDualTest());
    this.miniBezels.forEach(bezel => bezel.addEventListener('click', () => {
      if (this.lastSnapshot?.phase === 'lobby') this.togglePopover('mode');
    }));

    // Popover close & tabs
    this.q<HTMLButtonElement>('.pop-close-btn').addEventListener('click', () =>
      this.setPopoverOpen(false)
    );
    (Object.keys(this.popoverTabs) as PopoverTab[]).forEach((tab) => {
      this.popoverTabs[tab].addEventListener('click', () => this.setPopoverTab(tab));
    });

    // Room popover actions
    this.popoverCopyBtn.addEventListener('click', () => void this.handleCopyInvite());
    this.popoverDualBtn.addEventListener('click', () => this.callbacks.onOpenDualTest());
    const doJoin = async () => {
      const code = this.popoverJoinInput.value.trim().toUpperCase();
      if (this.popoverJoinBtn.disabled) return;
      if (!/^[A-Z0-9_-]{4,8}$/.test(code)) {
        this.setJoinStatus(() => t('请输入 4–8 位房间码', 'Enter a 4–8 character code.'));
        return;
      }
      this.popoverJoinBtn.disabled = true;
      this.setJoinStatus(() => t(`正在接入演播室 ${code}`, `Joining ${code}…`));
      try {
        await this.callbacks.onJoinRoom(code);
        this.setJoinStatus(() => t(`✅ 已接入房间 ${code}`, `✅ Joined ${code}`));
        this.popoverJoinInput.value = '';
        this.showToast(() => t(`📡 已进入房间 ${code}`, `📡 Joined room ${code}`));
        if (this.activePopoverTab === 'room') this.setPopoverOpen(false);
      } catch {
        this.setJoinStatus(() => t('⚠ 房间连接失败', '⚠ Could not join. Check the code.'));
      } finally {
        this.popoverJoinBtn.disabled = false;
      }
    };
    this.popoverJoinBtn.addEventListener('click', () => void doJoin());
    this.popoverJoinInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        void doJoin();
      }
    });

    // Avatar customizer delegated clicks
    this.avatarColorRow.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.av-swatch-btn');
      if (!btn) return;
      const idx = Number(btn.dataset.color);
      if (!Number.isNaN(idx)) {
        this.callbacks.onUpdateAvatar({ colorIndex: idx });
      }
    });
    this.avatarHatRow.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.av-chip-btn');
      if (!btn?.dataset.hat) return;
      this.callbacks.onUpdateAvatar({ hatId: btn.dataset.hat as AvatarStyle['hatId'] });
    });
    this.avatarGlassesRow.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.av-chip-btn');
      if (!btn?.dataset.glasses) return;
      this.callbacks.onUpdateAvatar({
        glassesId: btn.dataset.glasses as AvatarStyle['glassesId'],
      });
    });
    this.avatarBadgeRow.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.av-chip-btn');
      if (!btn?.dataset.badge) return;
      this.callbacks.onUpdateAvatar({ badgeId: btn.dataset.badge as AvatarStyle['badgeId'] });
    });

    // Mode switcher delegated clicks
    this.modeListEl.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.pop-mode-card');
      if (!btn?.dataset.mode) return;
      const mode = btn.dataset.mode as GameMode;
      this.setPopoverOpen(false);
      if (this.lastSnapshot?.phase === 'lobby') this.callbacks.onStartShow?.(mode);
      else this.callbacks.onReplay(mode);
    });
  }

  private startShow(): void {
    if (this.lastSnapshot?.phase !== 'lobby' || this.lastSnapshot.isPreview) return;
    this.setPopoverOpen(false);
    this.callbacks.onStartShow?.('medley');
  }

  private canPlay(): boolean {
    return this.lastSnapshot?.phase === 'playing' && !this.lastSnapshot.isPreview
      && !this.guideDialog.open && !this.resultModal.leaderboardOpen && !document.hidden;
  }

  private skipRuleCard(): void {
    if (this.lastSnapshot?.phase !== 'rule_card' || this.ruleCardEl.disabled || this.ruleCardEl.hidden
      || this.guideDialog.open || this.resultModal.leaderboardOpen || this.popoverOpen || document.hidden) return;
    this.callbacks.onSkipRuleCard?.();
  }

  private press(source: number | string, dir: ActionDir): void {
    if (this.holds.has(source)) return;
    this.holds.set(source, dir);
    this.callbacks.onInput(dir);
    this.syncHolds();
  }

  private release(source: number | string): void {
    if (this.holds.delete(source)) this.syncHolds();
  }

  private syncHolds(): void {
    let next: HoldDir = 0;
    let minus = false;
    let plus = false;
    for (const dir of this.holds.values()) {
      next = dir;
      if (dir === -1) minus = true;
      else plus = true;
    }
    this.minusBtn.classList.toggle('is-held', minus);
    this.plusBtn.classList.toggle('is-held', plus);
    this.callbacks.onHoldChange?.(next);
  }

  private clearHolds(): void {
    for (const [source, dir] of this.holds) {
      if (typeof source !== 'number') continue;
      const btn = dir === -1 ? this.minusBtn : this.plusBtn;
      if (btn.hasPointerCapture?.(source)) btn.releasePointerCapture(source);
    }
    this.holds.clear();
    this.syncHolds();
    this.minusBtn.classList.remove('is-pressed');
    this.plusBtn.classList.remove('is-pressed');
  }

  private setChatOpen(open: boolean): void {
    if (open && !this.canPlay()) return;
    if (this.danmakuBarEl.hidden === !open) return;
    if (open) this.setPopoverOpen(false);
    this.danmakuBarEl.hidden = !open;
    this.chatTrigger.setAttribute('aria-expanded', String(open));
  }

  private sendChat(index: number): void {
    if (!this.canPlay() || !this.lastSnapshot) return;
    this.callbacks.onQuickChat(QUICK_CHATS[this.lastSnapshot.activeAct][index]);
    this.setChatOpen(false);
  }

  private syncRoomButton(): void {
    const code = this.lastRoomCode || 'LIVE';
    const prefix = document.createElement('span');
    prefix.textContent = 'ROOM ';
    this.roomBtn.classList.toggle('long-code', code.length > 6);
    this.roomBtn.replaceChildren(prefix, code);
  }

  private async handleCopyInvite(): Promise<void> {
    try {
      await this.callbacks.onCopyInvite();
      if (this.listeners.signal.aborted) return;
      this.roomBtn.textContent = t('已复制!', 'Copied!');
      this.roomBtn.classList.add('is-copied');
      this.popoverCopyBtn.textContent = t('已复制!', 'Copied!');
      window.clearTimeout(this.copyTimer);
      this.copyTimer = window.setTimeout(() => {
        this.syncRoomButton();
        this.roomBtn.classList.remove('is-copied');
        this.popoverCopyBtn.textContent = t('🔗 复制邀请链接', '🔗 Copy Invite');
      }, 1400);
    } catch {
      const code = this.lastRoomCode;
      this.showToast(() => t(`请分享房间码 ${code}`, `Share room code ${code}`));
    }
  }

  private handleKeyDown(e: KeyboardEvent): void {
    const snapshot = this.lastSnapshot;
    if (!snapshot || snapshot.isPreview || this.resultModal.leaderboardOpen) return;
    if (e.key === 'Escape') {
      if (this.guideDialog.open) return; // Native dialog cancel restores focus.
      this.setChatOpen(false);
      this.setPopoverOpen(false);
      return;
    }
    const target = e.target;
    if (target instanceof HTMLElement && (target.matches('input, textarea, select') || target.isContentEditable)) return;
    if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.code === 'KeyM') {
      if (!e.repeat) this.callbacks.onToggleMute();
      return;
    }
    if (this.guideDialog.open) return;
    const activate = e.code === 'Space' || e.key === ' ' || e.key === 'Enter' || e.code === 'Enter';
    if (snapshot.phase === 'lobby' && !this.popoverOpen && activate) {
      // Preserve native activation when tabbing through the secondary controls.
      if (target instanceof HTMLButtonElement && !target.matches('.start-show')) return;
      e.preventDefault();
      if (!e.repeat) this.startShow();
      return;
    }
    const key = e.code || e.key.toLowerCase();
    const dir = key === 'KeyA' || key === 'ArrowLeft' || key === 'a' || key === 'arrowleft' ? -1
      : key === 'KeyD' || key === 'ArrowRight' || key === 'd' || key === 'arrowright' ? 1 : 0;
    if (snapshot.phase === 'rule_card' && !this.popoverOpen) {
      if (activate && target instanceof HTMLButtonElement && target.matches('.gear-btn, .room-btn, [data-action="toggle-lang"]')) return;
      if (activate || dir || e.key.length === 1 || key === 'Minus' || key === 'Equal' ||
          key === 'NumpadAdd' || key === 'NumpadSubtract' || key === 'NumpadEnter') {
        e.preventDefault();
        if (!e.repeat) this.skipRuleCard();
      }
      return;
    }
    if (!this.canPlay()) return;
    const digit = /^(?:Digit|Numpad)?([1-4])$/.exec(key);
    if (digit) {
      e.preventDefault();
      if (!e.repeat) this.sendChat(Number(digit[1]) - 1);
      return;
    }
    if (this.popoverOpen) return;
    if (!dir) return;
    e.preventDefault();
    if (!e.repeat) this.press(key, dir);
  }

  private togglePopover(tab: PopoverTab): void {
    if (this.lastSnapshot?.isPreview) return;
    if (this.popoverOpen && this.activePopoverTab === tab) {
      this.setPopoverOpen(false);
    } else {
      this.setPopoverTab(tab);
      this.setPopoverOpen(true);
    }
  }

  private setPopoverOpen(open: boolean): void {
    if (open) {
      this.clearHolds();
      this.setChatOpen(false);
    }
    this.popoverOpen = open;
    this.popoverEl.inert = !open;
    this.gearBtn.setAttribute('aria-expanded', String(open));
    this.popoverEl.classList.toggle('is-open', open);
    this.popoverEl.setAttribute('aria-hidden', open ? 'false' : 'true');
    if (open) {
      this.setJoinStatus(() => '');
    }
  }

  private setPopoverTab(tab: PopoverTab): void {
    this.activePopoverTab = tab;
    (Object.keys(this.popoverTabs) as PopoverTab[]).forEach((k) => {
      this.popoverTabs[k].classList.toggle('is-active', k === tab);
      this.popoverPanels[k].classList.toggle('is-active', k === tab);
    });
  }

  private setJoinStatus(message: () => string): void {
    this.joinMessage = message;
    this.popoverJoinStatusEl.textContent = message();
  }

  private showToast(message: () => string): void {
    this.toastMessage = message;
    this.toastEl.textContent = message();
    this.toastEl.classList.add('is-visible');
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
    }
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.remove('is-visible');
      this.toastTimer = null;
    }, 2200);
  }

  private mainSize!: CanvasSize;
  private mainViewport?: DOMRectReadOnly;
  private cameraMove: { animation: Animation; from: DOMRectReadOnly } | null = null;
  private miniSizes: CanvasSize[] = [];
  private frozenFrame = '';

  private setupResizeObserver(): void {
    const dirty = () => { this.sizeDirty = true; };
    const { signal } = this.listeners;
    window.addEventListener('resize', dirty, { signal });
    if (typeof ResizeObserver === 'undefined') return;
    this.resizeObserver = new ResizeObserver(dirty);
    this.resizeObserver.observe(this.q('.monitor-wall'));
  }

  private syncCanvasSizes(travelMs: number): void {
    this.cameraMove?.animation.cancel();
    this.cameraMove = null;
    const from = this.mainViewport;
    // Batch layout reads before any backing-store writes. Resize only just before painting.
    const main = this.mainCanvas.getBoundingClientRect();
    const minis = this.focused ? [] : this.miniCanvases.map(canvas => canvas.getBoundingClientRect());
    this.vuVisible = this.q<HTMLElement>('.vu-meter-box').offsetWidth > 0;
    this.mainViewport = main;
    this.mainSize = this.syncCanvasSize(this.mainCanvas, main, 1.5, MAIN_PIXEL_LIMIT);
    this.miniSizes = minis.map((rect, i) => this.syncCanvasSize(this.miniCanvases[i], rect, 1));
    this.sizeDirty = false;

    // Lay out the destination once. Move the bezel from the previous aperture
    // using its center, which is shared by the canvas and the symmetric frame.
    if (!travelMs || !from?.width || !from.height || !main.width || !main.height ||
        !this.mainBezel.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const dx = from.left - main.left + (from.width - main.width) / 2;
    const dy = from.top - main.top + (from.height - main.height) / 2;
    const animation = this.mainBezel.animate([
      { transform: `translate(${dx}px,${dy}px) scale(${from.width / main.width},${from.height / main.height})` },
      { transform: 'translate(0,0) scale(1,1)' },
    ], { duration: travelMs, easing: 'cubic-bezier(.22, 1, .36, 1)' });
    this.cameraMove = { animation, from };
    animation.onfinish = () => {
      if (this.cameraMove?.animation !== animation) return;
      this.cameraMove = null;
      this.frozenFrame = '';
    };
  }

  private syncCanvasSize(
    canvas: HTMLCanvasElement, { width: w, height: h }: DOMRectReadOnly, maxDpr: number, maxPixels = Infinity
  ): CanvasSize {
    const dpr = Math.min(window.devicePixelRatio || 1, maxDpr, Math.sqrt(maxPixels / (w * h)));
    const pxW = Math.max(1, Math.min(maxPixels, Math.floor(w * dpr)));
    const pxH = Math.max(1, Math.min(Math.floor(maxPixels / pxW), Math.floor(h * dpr)));
    if (canvas.width !== pxW || canvas.height !== pxH) {
      // Shrink first on rotation so even the intermediate buffer stays within budget.
      if (canvas.height > pxH) canvas.height = pxH;
      if (canvas.width !== pxW) canvas.width = pxW;
      if (canvas.height !== pxH) canvas.height = pxH;
      const slot = this.miniCanvases.indexOf(canvas);
      if (slot >= 0) {
        this.miniCache[slot].renderedHighlightRef = undefined;
      } else {
        this.frozenFrame = '';
      }
    }
    // Cover the exact integer buffer while retaining CSS coordinates for all acts.
    return { w, h, scaleX: pxW / (w || 1), scaleY: pxH / (h || 1) };
  }

  /** Mechanical press and VU needle kick. */
  public triggerButtonFlash(dir: ActionDir): void {
    const btn = dir === -1 ? this.minusBtn : this.plusBtn;
    btn.classList.add('is-pressed');
    const now = performance.now();
    if (now - this.lastVuKickMs > 40) {
      this.lastVuKickMs = now;
      this.vuKick = Math.min(1, this.vuKick + 0.42);
    }

    const existing = this.buttonFlashTimers[dir];
    if (existing !== null) {
      window.clearTimeout(existing);
    }
    this.buttonFlashTimers[dir] = window.setTimeout(() => {
      btn.classList.remove('is-pressed');
      this.buttonFlashTimers[dir] = null;
    }, 125);
  }

  public update(
    snapshot: ShowSnapshot,
    hud: ActHudInfo,
    assets: AssetBundle,
    dtMs: number
  ): void {
    const previous = this.lastSnapshot;
    this.lastSnapshot = snapshot;
    const dt = Math.max(1, Math.min(dtMs, 100));
    this.clockSecAccum += dt * 0.001;
    const nowMs = Date.now();
    const act = this.acts[snapshot.activeAct];
    const { phase, phaseElapsedMs: elapsed, phaseDurationMs: duration, isPreview } = snapshot;
    const changed = previous?.phase !== phase || previous.activeAct !== snapshot.activeAct ||
      previous.matchId !== snapshot.matchId || previous.isPreview !== isPreview ||
      previous.mode !== snapshot.mode;
    const focused = !isPreview && (phase === 'zoom_in' || phase === 'rule_card' || phase === 'playing'
      || (phase === 'switching' && elapsed >= ZOOM_OUT_MS));

    if (changed) {
      this.shellEl.dataset.phase = phase;
      this.shellEl.classList.toggle('is-preview', isPreview);
      this.shellEl.inert = isPreview;
      this.q<HTMLElement>('.lobby-card').hidden = isPreview || phase !== 'lobby';
      this.q<HTMLElement>('.control-deck').inert = isPreview || (phase !== 'playing' && phase !== 'rule_card');
      if (this.guideDialog.open && (isPreview || phase === 'result' || phase === 'lobby' || previous?.phase === 'lobby')) {
        this.guideDialog.close();
      }
      this.setPopoverOpen(false);
      this.setChatOpen(false);
      this.resultModal.closeLeaderboard();
      // Also covers a background tab that skipped the intervening phases.
      this.clearHolds();
      this.syncActChrome(snapshot, act);
      this.syncRuleCard(snapshot);
      this.onAirLampEl.classList.toggle('is-switching', phase === 'switching');
    }

    if (phase === 'rule_card' && snapshot.ruleCard && !isPreview) {
      if (!changed && previous?.ruleCard?.selfTag !== snapshot.ruleCard.selfTag) {
        this.q('.rule-self').textContent = snapshot.ruleCard.selfTag;
      }
      const locked = elapsed < (snapshot.ruleCard.skipReadyMs ?? RULE_SKIP_READY_MS);
      if (this.ruleCardEl.disabled !== locked) this.ruleCardEl.disabled = locked;
    }

    let travel = 0;
    if (focused !== this.focused) {
      this.focused = focused;
      // Late joiners have only the remaining portion of this shot to travel.
      const remaining = focused ? duration - elapsed : ZOOM_OUT_MS - elapsed;
      const cutting = phase === 'switching' || phase === 'zoom_in' || phase === 'result';
      travel = cutting ? Math.max(0, Math.min(520, remaining)) : phase === 'lobby' ? 420 : 0;
      this.shellEl.style.setProperty('--travel', `${travel}ms`);
      this.shellEl.classList.toggle('mode-focused', focused);
      this.shellEl.classList.toggle('mode-panorama', !focused);
      this.sizeDirty = true;
    }

    const paintMinis = !focused && (changed || this.sizeDirty || nowMs - this.lastMiniRenderMs >= MINI_INTERVAL_MS);
    if (this.sizeDirty) this.syncCanvasSizes(travel);
    this.updateLiveHud(snapshot, hud, dt);
    if (!isPreview) this.syncMetaUi(snapshot);
    this.renderMainMonitor(snapshot, hud, act, assets, dt, nowMs);
    if (paintMinis) {
      this.lastMiniRenderMs = nowMs;
      this.renderMiniMonitors(snapshot, assets, dt);
    }
    this.resultModal.update(snapshot, assets);
  }

  private syncRuleCard(snapshot: ShowSnapshot, entering = true): void {
    const card = snapshot.ruleCard;
    this.ruleCardEl.hidden = snapshot.isPreview || snapshot.phase !== 'rule_card' || !card;
    if (!card || this.ruleCardEl.hidden) return;
    // Offset a late join once. A language change keeps the existing countdown.
    if (entering) {
      this.ruleCardEl.style.setProperty('--entry-offset', `-${snapshot.phaseElapsedMs}ms`);
      this.ruleCardEl.style.setProperty('--rule-duration', `${snapshot.phaseDurationMs}ms`);
    }
    this.ruleCardEl.dataset.act = String(card.actId);
    this.q('.rule-card .rule-cam').textContent = `CAM ${card.actId}`;
    this.q('.rule-self').textContent = card.selfTag;
    this.q<HTMLElement>('.final-badge').hidden = !card.isFinalX2 || card.selfTag.includes('×2');
    this.q('.rule-headline').textContent = card.headline;
    this.q('.rule-subline').textContent = card.subline;
    this.q('.rule-card .rule-minus').textContent = `− ${card.minusVerb}`;
    this.q('.rule-card .rule-plus').textContent = plusBadge(card.plusVerb);
  }

  private syncActChrome(snapshot: ShowSnapshot, actMod: ActModule): void {
    this.q('.guide-confirm').textContent = snapshot.phase === 'lobby'
      ? t('知道了！一键开播', 'GOT IT — GO LIVE!') : t('知道了！继续直播', 'GOT IT!');
    this.q('.camera-name').textContent = actMod.camLabel || `STUDIO CAM ${snapshot.activeAct}`;
    this.camBadgeEl.textContent = `CAM ${snapshot.activeAct}`;
    this.actTitleEl.textContent = DIRECTIVES[snapshot.activeAct];
    const single = snapshot.mode !== 'medley';
    this.shellEl.querySelectorAll<HTMLElement>('.show-dots i').forEach((dot, index) => {
      dot.hidden = single && index !== 0;
      dot.classList.toggle('current', single || index + 1 === snapshot.activeAct);
    });

    // Keep the hold instruction before the physical + glyph, just like the rule badge.
    const { minusVerb, plusVerb } = RULE_CARDS[snapshot.activeAct];
    const plus = plusBadge(plusVerb);
    const [prefix, action] = plus.split('+');
    const hold = this.q<HTMLElement>('.arcade-hold');
    hold.textContent = prefix.trim();
    hold.hidden = !prefix;
    this.minusLabelEl.textContent = minusVerb;
    this.plusLabelEl.textContent = action.trim();
    this.minusBtn.setAttribute('aria-label', `− ${minusVerb}`);
    this.plusBtn.setAttribute('aria-label', plus);

    // Update 4 quick-danmaku pills
    QUICK_CHATS[snapshot.activeAct].forEach((text, i) => {
      const btn = this.danmakuBtns[i];
      if (!btn) return;
      btn.dataset.text = text;
      const txtEl = btn.querySelector('.dm-txt');
      if (txtEl) txtEl.textContent = text;
    });

    // Update CAM checklist tape
    ([1, 2, 3] as ActId[]).forEach((id) => {
      const item = this.camCheckItems[id];
      const isCurrent = id === snapshot.activeAct;
      const isDone =
        (snapshot.mode === 'medley' && id < snapshot.activeAct) ||
        (snapshot.phase === 'result' && (snapshot.mode === 'medley' || isCurrent));
      item.classList.toggle('is-active', isCurrent);
      item.classList.toggle('is-done', isDone);
      const mark = item.querySelector('.cc-mark');
      if (mark) mark.textContent = isDone ? '✓' : isCurrent ? '●' : '';
    });

    // Highlight active mode card in popover
    this.modeListEl.querySelectorAll<HTMLButtonElement>('.pop-mode-card').forEach((card) => {
      card.classList.toggle('is-selected', card.dataset.mode === snapshot.mode);
    });
  }

  private syncArcadeGuide(snapshot: ShowSnapshot, hud: ActHudInfo): void {
    const hint = snapshot.phase === 'playing' && !snapshot.isPreview ? hud.guideHint?.trim() ?? '' : '';
    const dir = hint ? hud.suggestedDir ?? 0 : 0;
    if (dir === this.lastGuideDir && hint === this.lastGuideHint) return;

    if (dir !== this.lastGuideDir) {
      this.arcadeGuide.dataset.dir = String(dir);
      this.minusBtn.classList.toggle('is-suggested', dir === -1);
      this.plusBtn.classList.toggle('is-suggested', dir === 1);
      this.lastGuideDir = dir;
    }
    if (hint !== this.lastGuideHint) {
      this.arcadeGuideText.textContent = hint;
      if (Boolean(hint) !== Boolean(this.lastGuideHint)) this.arcadeGuide.hidden = !hint;
      this.lastGuideHint = hint;
    }
  }

  private updateLiveHud(snapshot: ShowSnapshot, hud: ActHudInfo, dtMs: number): void {
    this.syncArcadeGuide(snapshot, hud);
    const seconds = snapshot.showRemainingSec;
    const clock = `${seconds}s`;
    if (this.clockEl.textContent !== clock) this.clockEl.textContent = clock;
    this.clockEl.classList.toggle('is-urgent', seconds <= 10 && snapshot.phase === 'playing');

    this.onAirLampEl.classList.toggle('is-danger', hud.danger || hud.rescueOnly);
    this.updateVuNeedles(hud, dtMs * 0.001, snapshot.phase === 'playing');

    if (this.focused) return;
    const frameSec = Math.floor((snapshot.phase === 'lobby' ? snapshot.phaseElapsedMs : snapshot.matchElapsedMs) / 1000);
    this.miniTimeLabels.forEach((label, i) => {
      const sec = (47 * 60 + 18 + frameSec + i * 8) % 3600;
      const time = `23:${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
      if (label.textContent !== time) label.textContent = time;
    });
  }

  private updateVuNeedles(hud: ActHudInfo, dtSec: number, live: boolean): void {
    this.vuKick = Math.max(0, this.vuKick - dtSec * 3.2);
    if (!this.vuVisible || document.hidden) return;

    const ratio = Math.max(0, Math.min(1, hud.meterRatio));
    const t = this.clockSecAccum;
    // Bridge the gaps between remote samples, then let a steady meter settle.
    if (ratio !== this.lastVuRatio || this.vuKick > 0) this.vuWaveUntil = t + 0.2;
    this.lastVuRatio = ratio;
    const signal = live && (t < this.vuWaveUntil || hud.danger);
    const waveL = signal ? Math.sin(t * 11.3) * 0.09 + Math.sin(t * 23.1) * 0.04 : 0;
    const waveR = signal ? Math.cos(t * 9.7) * 0.09 + Math.sin(t * 19.4) * 0.05 : 0;
    const targetL = Math.max(0.06, Math.min(1, 0.14 + ratio * 0.62 + this.vuKick * 0.42 + (hud.danger ? 0.16 : 0) + waveL));
    const targetR = Math.max(0.06, Math.min(1, 0.12 + ratio * 0.58 + this.vuKick * 0.36 + (hud.danger ? 0.18 : 0) + waveR));
    const smooth = 1 - Math.exp(-dtSec * 14);
    this.vuLevelL += (targetL - this.vuLevelL) * smooth;
    this.vuLevelR += (targetR - this.vuLevelR) * smooth;

    const degL = Math.round(this.vuLevelL * 200) / 2 - 50;
    const degR = Math.round(this.vuLevelR * 200) / 2 - 50;
    if (degL !== this.vuAngleL) {
      this.vuAngleL = degL;
      this.vuNeedleLeft.style.transform = `rotate(${degL}deg)`;
    }
    if (degR !== this.vuAngleR) {
      this.vuAngleR = degR;
      this.vuNeedleRight.style.transform = `rotate(${degR}deg)`;
    }
  }

  private syncMetaUi(snapshot: ShowSnapshot): void {
    // Room code
    if (this.lastRoomCode !== snapshot.roomCode) {
      this.lastRoomCode = snapshot.roomCode;
      const codeDisp = snapshot.roomCode || 'LIVE';
      if (!this.roomBtn.classList.contains('is-copied')) this.syncRoomButton();
      this.popoverRoomCodeEl.textContent = codeDisp;
    }
    if (this.lastMuted !== snapshot.muted) {
      this.lastMuted = snapshot.muted;
      this.shellEl.querySelectorAll('[data-mute]').forEach(btn => {
        const status = snapshot.muted ? t('关', ' Off') : t('开', ' On');
        btn.textContent = `${snapshot.muted ? '🔇' : '🔊'} ${t('音效', 'SFX')}${this.popoverEl.contains(btn) ? status : ''}`;
        btn.setAttribute('aria-pressed', String(!snapshot.muted));
      });
    }

    if (!this.popoverOpen) return;
    const network = snapshot.isOnline ? '● ONLINE SYNC' : '● LOCAL STUDIO';
    if (this.popoverNetPillEl.textContent !== network) {
      this.popoverNetPillEl.textContent = network;
      this.popoverNetPillEl.classList.toggle('is-online', snapshot.isOnline);
    }

    // P1-P4 Guest cards (re-render only when scores/names/avatars/roles change)
    const seatsSig = snapshot.seats
      .map(
        (s) =>
          `${s.seatId}:${s.name}:${s.isBot ? 1 : 0}:${Math.round(s.score)}:${s.color}:${s.symbol}:${s.avatar.hatId}:${s.avatar.glassesId}`
      )
      .join('|') + `|me:${snapshot.mySeatId}`;

    if (seatsSig !== this.lastSeatsSig) {
      this.lastSeatsSig = seatsSig;
      this.renderGuestStrip(snapshot.seats, snapshot.mySeatId);
    }

    // Sync avatar customizer active buttons for mySeat
    const mySeat = snapshot.seats.find((s) => s.seatId === snapshot.mySeatId);
    if (mySeat) {
      const av = mySeat.avatar;
      const avSig = `${av.colorIndex}:${av.hatId}:${av.glassesId}:${av.badgeId}`;
      if (avSig !== this.lastAvatarSig) {
        this.lastAvatarSig = avSig;
        this.avatarColorRow.querySelectorAll<HTMLButtonElement>('.av-swatch-btn').forEach((b) => {
          b.classList.toggle('is-selected', Number(b.dataset.color) === av.colorIndex);
        });
        this.avatarHatRow.querySelectorAll<HTMLButtonElement>('.av-chip-btn').forEach((b) => {
          b.classList.toggle('is-selected', b.dataset.hat === av.hatId);
        });
        this.avatarGlassesRow.querySelectorAll<HTMLButtonElement>('.av-chip-btn').forEach((b) => {
          b.classList.toggle('is-selected', b.dataset.glasses === av.glassesId);
        });
        this.avatarBadgeRow.querySelectorAll<HTMLButtonElement>('.av-chip-btn').forEach((b) => {
          b.classList.toggle('is-selected', b.dataset.badge === av.badgeId);
        });
      }
    }
  }

  private renderGuestStrip(seats: SeatMeta[], mySeatId: number): void {
    this.guestStripEl.innerHTML = seats
      .map((s) => {
        const isMe = s.seatId === mySeatId;
        const hat = HAT_EMOJI_MAP[s.avatar.hatId] || '🎓';
        const glasses = GLASSES_EMOJI_MAP[s.avatar.glassesId] || '';
        const badge = isMe ? 'YOU' : s.isBot ? 'AI' : 'LIVE';
        return `
          <div class="guest-card ${isMe ? 'is-me' : ''}" style="--g-color:${escapeHtml(s.color)}">
            <div class="guest-pip" style="background:${escapeHtml(s.color)}">
              <span class="gp-hat">${hat}</span>
              <span class="gp-sym">${escapeHtml(s.symbol)}${glasses}</span>
            </div>
            <div class="guest-meta">
              <div class="guest-top">
                <span class="guest-name">${escapeHtml(s.name)}</span>
                <span class="guest-tag ${isMe ? 't-you' : s.isBot ? 't-bot' : 't-live'}">${badge}</span>
              </div>
              <div class="guest-score">${Math.round(s.score)}</div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  private renderMainMonitor(
    snapshot: ShowSnapshot,
    hud: ActHudInfo,
    actMod: ActModule,
    assets: AssetBundle,
    dtMs: number,
    nowMs: number
  ): void {
    const ctx = this.mainCtx;
    if (!ctx) return;

    const size = this.mainSize;
    let { w, h } = size;
    if (w <= 0 || h <= 0) return;
    if (this.cameraMove) {
      // Follow the compositor's eased scale without reading layout or stretching the artwork.
      const { animation, from } = this.cameraMove;
      const remaining = 1 - (animation.effect?.getComputedTiming().progress ?? 1);
      w += (from.width - w) * remaining;
      h += (from.height - h) * remaining;
    }

    const highlight = snapshot.phase === 'result' ? snapshot.highlights[snapshot.activeAct] : undefined;
    const frame = highlight ? [snapshot.matchId, highlight.roundIndex, highlight.stampText, assets.loadedCount].join('|') : '';
    if (frame && frame === this.frozenFrame) return;
    this.frozenFrame = frame;

    ctx.save();
    const moving = w !== size.w || h !== size.h;
    if (moving) ctx.setTransform(this.mainCanvas.width / w, 0, 0, this.mainCanvas.height / h, 0, 0);
    else ctx.setTransform(size.scaleX, 0, 0, size.scaleY, 0, 0);
    ctx.fillStyle = '#14100d';
    ctx.fillRect(0, 0, w, h);

    const state = snapshot.actStates[snapshot.activeAct];
    if (highlight) {
      actMod.renderSnapshot(ctx, w, h, highlight, assets);
    } else if (state != null) {
      // The live strip sits outside the tube. Every act owns its full viewport.
      const idle = snapshot.phase === 'lobby';
      actMod.render(ctx, w, h, state, snapshot.seats, snapshot.mySeatId, dtMs,
        idle ? snapshot.phaseElapsedMs * 0.55 : snapshot.actElapsedMs, assets, idle ? 'mini' : 'main');
    }

    if (snapshot.phase === 'playing') {
      this.crt.drawDanmakuOverlay(ctx, w, h, snapshot.danmaku, nowMs, snapshot.activeAct, snapshot.isPreview);
    } else if (snapshot.phase === 'switching') {
      const progress = snapshot.isPreview ? snapshot.switchProgress
        : (snapshot.phaseElapsedMs - ZOOM_OUT_MS + 85) / 170;
      this.crt.drawSwitchStatic(ctx, w, h, progress);
    }

    // Keep one glass texture throughout the move, independent of the act's viewport.
    if (moving) ctx.setTransform(size.scaleX, 0, 0, size.scaleY, 0, 0);
    this.crt.drawCrtGlass(ctx, size.w, size.h, {
      isMini: false,
      danger: hud.danger && snapshot.phase === 'playing',
      rescueOnly: hud.rescueOnly && snapshot.phase === 'playing',
      timeSec: this.clockSecAccum,
    });

    ctx.restore();
  }

  private renderMiniMonitors(
    snapshot: ShowSnapshot,
    assets: AssetBundle,
    dtMs: number
  ): void {
    const otherActs: [ActId, ActId] =
      snapshot.activeAct === 1
        ? [2, 3]
        : snapshot.activeAct === 2
          ? [1, 3]
          : [1, 2];

    for (let slot = 0; slot < 2; slot++) {
      const camId = otherActs[slot];
      const ctx = this.miniCtxs[slot];
      const cache = this.miniCache[slot];

      // Update monitor bezel header label
      if (cache.camId !== camId) {
        cache.camId = camId;
        cache.renderedHighlightRef = undefined;
        const mod = this.acts[camId];
        this.miniCamLabels[slot].textContent = mod.camLabel || `STUDIO CAM ${camId}`;
      }

      if (!ctx) continue;
      const { w, h, scaleX, scaleY } = this.miniSizes[slot];
      if (w <= 0 || h <= 0) continue;

      const isFinishedAct =
        snapshot.mode === 'medley' && (camId < snapshot.activeAct || snapshot.phase === 'result');
      const highlight = snapshot.highlights[camId];

      // If this act finished and has a highlight snapshot, render it once and keep frozen!
      if (isFinishedAct && highlight) {
        if (
          cache.renderedHighlightRef === highlight &&
          cache.renderedAssetCount === assets.loadedCount
        ) {
          continue;
        }
        cache.renderedHighlightRef = highlight;
        cache.renderedAssetCount = assets.loadedCount;

        ctx.save();
        ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
        ctx.fillStyle = '#14100d';
        ctx.fillRect(0, 0, w, h);
        try {
          this.acts[camId].renderSnapshot(ctx, w, h, highlight, assets);
        } catch {
          // Graceful fallback if snapshot state is incomplete
        }
        this.crt.drawCrtGlass(ctx, w, h, { isMini: true, timeSec: this.clockSecAccum });
        ctx.restore();
        continue;
      }

      cache.renderedHighlightRef = undefined;

      ctx.save();
      ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
      ctx.fillStyle = '#14100d';
      ctx.fillRect(0, 0, w, h);

      const actState = snapshot.actStates[camId];
      if (actState !== undefined) {
        this.acts[camId].render(
          ctx,
          w,
          h,
          actState,
          snapshot.seats,
          snapshot.mySeatId,
          dtMs,
          snapshot.phase === 'lobby' ? snapshot.phaseElapsedMs * 0.55 : snapshot.matchElapsedMs,
          assets,
          'mini'
        );
      }

      this.crt.drawStandbyBadge(ctx, h);
      this.crt.drawCrtGlass(ctx, w, h, { isMini: true, timeSec: this.clockSecAccum });
      ctx.restore();
    }
  }

  public destroy(): void {
    this.unsubscribeLang();
    this.listeners.abort();
    this.cameraMove?.animation.cancel();
    if (this.guideDialog.open) this.guideDialog.close();
    this.clearHolds();
    window.clearTimeout(this.copyTimer);

    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }

    (['-1', '1'] as const).forEach((k) => {
      const dir = Number(k) as ActionDir;
      const t = this.buttonFlashTimers[dir];
      if (t !== null) {
        window.clearTimeout(t);
        this.buttonFlashTimers[dir] = null;
      }
    });

    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }

    this.resultModal.destroy();
    this.root.innerHTML = '';
  }
}
