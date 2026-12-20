import { isEn, onLangChange, t } from '../engine/i18n';
import type {
  ActId,
  ActModule,
  ActSnapshot,
  AssetBundle,
  AvatarStyle,
  GameMode,
  LeaderboardRow,
  SeatMeta,
  ShellCallbacks,
  ShowSnapshot,
} from '../engine/types';
import { ZOOM_OUT_MS } from '../engine/director';
import { CrtOverlayRenderer } from './crtOverlay';

interface ComedyAward {
  label: string;
  tone: 'gold' | 'crimson' | 'mint' | 'violet';
}

const HAT_ICONS: Record<AvatarStyle['hatId'], string> = {
  grad: '🎓',
  crown: '👑',
  party: '🎉',
  headband: '🔥',
};

const GLASSES_LABELS: Record<AvatarStyle['glassesId'], string> = {
  none: '',
  round: '👓',
  shades: '🕶',
  spiral: '🌀',
};

const ACT_IDS: ActId[] = [1, 2, 3];

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export class ResultModal {
  private readonly overlayEl: HTMLDivElement;
  private readonly acts: Record<ActId, ActModule>;
  private readonly callbacks: ShellCallbacks;
  private readonly crt: CrtOverlayRenderer;

  private isVisible = false;
  private renderedMatchId = '';
  private renderedAssetCount = -1;
  private renderedHighlightsSig = '';
  private lastLeaderboardSig = '';
  private activeTab: 'summary' | 'leaderboard' = 'summary';
  private inviteResetTimer: number | null = null;
  private readonly unsubscribeLang: () => void;
  private latestSnapshot?: ShowSnapshot;
  private latestAssets?: AssetBundle;
  private inviteState: 'idle' | 'copied' | 'code' = 'idle';
  // Cached DOM references inside overlay
  private readonly scoreNumEl: HTMLElement;
  private readonly bestBadgeEl: HTMLElement;
  private readonly modeTagEl: HTMLElement;
  private readonly tabSummaryBtn: HTMLButtonElement;
  private readonly tabLbBtn: HTMLButtonElement;
  private readonly bodyEl: HTMLDivElement;
  private readonly reelCanvases: Record<ActId, HTMLCanvasElement>;
  private readonly reelCards: Record<ActId, HTMLDivElement>;
  private readonly reelCaptions: Record<ActId, HTMLDivElement>;
  private readonly seatListEl: HTMLDivElement;
  private readonly leaderboardListEl: HTMLDivElement;
  private readonly replayBtn: HTMLButtonElement;
  private readonly switchMedleyBtn: HTMLButtonElement;
  private readonly inviteBtn: HTMLButtonElement;
  private readonly rankDialog = document.createElement('dialog');
  private readonly rankList: HTMLDivElement;
  private readonly rankScore: HTMLElement;
  private readonly rankBest: HTMLElement;
  private rankSignature = '';
  private roomCode = '';

  private currentMode: GameMode = 'medley';

  constructor(
    container: HTMLElement,
    acts: Record<ActId, ActModule>,
    callbacks: ShellCallbacks,
    crt: CrtOverlayRenderer
  ) {
    this.acts = acts;
    this.callbacks = callbacks;
    this.crt = crt;

    this.overlayEl = document.createElement('div');
    this.overlayEl.className = 'result-overlay';
    this.overlayEl.inert = true;
    this.overlayEl.setAttribute('aria-hidden', 'true');
    this.overlayEl.innerHTML = `
      <div class="result-board" role="dialog" aria-modal="true">
        <header class="result-header">
          <div class="result-header-left">
            <span class="result-onair-pill"></span>
            <h2 class="result-title"></h2>
            <span class="result-mode-tag"></span>
            <button type="button" data-action="toggle-lang"></button>
          </div>
          <div class="result-header-right">
            <div class="result-my-score-box">
              <span class="result-my-score-label"></span>
              <span class="result-my-score-num">0</span>
            </div>
            <div class="result-best-badge">BEST 0</div>
          </div>
        </header>

        <div class="result-tabs">
          <button type="button" class="result-tab-btn is-active" data-tab="summary"></button>
          <button type="button" class="result-tab-btn" data-tab="leaderboard"></button>
        </div>

        <div class="result-body" data-active-tab="summary">
          <section class="result-main-col">
            <div class="result-section-label">
              <span></span>
              <span class="result-tape-note"></span>
            </div>
            <div class="highlight-reel">
              ${ACT_IDS.map(
                (id) => `
                <div class="polaroid-card polaroid-cam-${id}" data-cam="${id}">
                  <div class="polaroid-tape">STUDIO CAM ${id}${id === 3 ? ' ×2' : ''}</div>
                  <div class="polaroid-frame">
                    <canvas class="polaroid-canvas" data-cam="${id}"></canvas>
                  </div>
                  <div class="polaroid-caption" data-cam="${id}"></div>
                </div>
              `
              ).join('')}
            </div>

            <div class="result-section-label">
              <span></span>
            </div>
            <div class="result-seat-list"></div>
          </section>

          <aside class="result-lb-col">
            <div class="result-section-label">
              <span></span>
              <span class="result-lb-sub">GLOBAL LIVE</span>
            </div>
            <div class="result-lb-list"></div>
          </aside>
        </div>

        <footer class="result-footer">
          <button type="button" class="result-replay-btn">
            <span class="result-replay-main"></span>
            <span class="result-replay-sub">PLAY AGAIN</span>
          </button>
          <div class="result-secondary-actions">
            <button type="button" class="result-alt-btn result-medley-btn"></button>
            <button type="button" class="result-alt-btn result-invite-btn"></button>
            <button type="button" class="result-alt-btn result-dual-btn"></button>
            <button type="button" class="result-alt-btn result-lobby-btn"></button>
          </div>
        </footer>
      </div>
    `;

    container.appendChild(this.overlayEl);

    this.scoreNumEl = this.overlayEl.querySelector('.result-my-score-num') as HTMLElement;
    this.bestBadgeEl = this.overlayEl.querySelector('.result-best-badge') as HTMLElement;
    this.modeTagEl = this.overlayEl.querySelector('.result-mode-tag') as HTMLElement;
    this.tabSummaryBtn = this.overlayEl.querySelector(
      '.result-tab-btn[data-tab="summary"]'
    ) as HTMLButtonElement;
    this.tabLbBtn = this.overlayEl.querySelector(
      '.result-tab-btn[data-tab="leaderboard"]'
    ) as HTMLButtonElement;
    this.bodyEl = this.overlayEl.querySelector('.result-body') as HTMLDivElement;

    this.reelCanvases = {
      1: this.overlayEl.querySelector('.polaroid-canvas[data-cam="1"]') as HTMLCanvasElement,
      2: this.overlayEl.querySelector('.polaroid-canvas[data-cam="2"]') as HTMLCanvasElement,
      3: this.overlayEl.querySelector('.polaroid-canvas[data-cam="3"]') as HTMLCanvasElement,
    };
    this.reelCards = {
      1: this.overlayEl.querySelector('.polaroid-card[data-cam="1"]') as HTMLDivElement,
      2: this.overlayEl.querySelector('.polaroid-card[data-cam="2"]') as HTMLDivElement,
      3: this.overlayEl.querySelector('.polaroid-card[data-cam="3"]') as HTMLDivElement,
    };
    this.reelCaptions = {
      1: this.overlayEl.querySelector('.polaroid-caption[data-cam="1"]') as HTMLDivElement,
      2: this.overlayEl.querySelector('.polaroid-caption[data-cam="2"]') as HTMLDivElement,
      3: this.overlayEl.querySelector('.polaroid-caption[data-cam="3"]') as HTMLDivElement,
    };

    this.seatListEl = this.overlayEl.querySelector('.result-seat-list') as HTMLDivElement;
    this.leaderboardListEl = this.overlayEl.querySelector('.result-lb-list') as HTMLDivElement;
    this.replayBtn = this.overlayEl.querySelector('.result-replay-btn') as HTMLButtonElement;
    this.switchMedleyBtn = this.overlayEl.querySelector('.result-medley-btn') as HTMLButtonElement;
    this.inviteBtn = this.overlayEl.querySelector('.result-invite-btn') as HTMLButtonElement;
    this.rankDialog.className = 'rank-dialog';
    this.rankDialog.setAttribute('aria-labelledby', 'rank-title');
    this.rankDialog.innerHTML = `
      <div class="rank-sheet">
        <header>
          <h2 id="rank-title"></h2>
          <button type="button" data-action="toggle-lang"></button>
          <button type="button" class="pop-close-btn">✕</button>
        </header>
        <div class="rank-personal">
          <span><span class="rank-score-label"></span> <b class="rank-score"></b></span>
          <span><span class="rank-best-label"></span> <b class="rank-best"></b></span>
        </div>
        <div class="result-lb-list"></div>
      </div>`;
    container.appendChild(this.rankDialog);
    this.rankList = this.rankDialog.querySelector('.result-lb-list')!;
    this.rankScore = this.rankDialog.querySelector('.rank-score')!;
    this.rankBest = this.rankDialog.querySelector('.rank-best')!;

    this.bindEvents();
    this.syncLanguage();
    this.unsubscribeLang = onLangChange(() => {
      this.syncLanguage();
      this.renderedHighlightsSig = this.lastLeaderboardSig = this.rankSignature = '';
      if (this.latestSnapshot && this.latestAssets) this.update(this.latestSnapshot, this.latestAssets);
      else if (this.latestSnapshot && this.leaderboardOpen) this.syncStandalone(this.latestSnapshot);
    });
  }

  private syncLanguage(): void {
    const label = (selector: string, text: string) => {
      this.overlayEl.querySelectorAll(selector).forEach(el => { el.textContent = text; });
    };
    this.overlayEl.querySelector('.result-board')!.setAttribute('aria-label', t('本场节目结算', 'Show results'));
    this.overlayEl.querySelector('.result-title')!.innerHTML =
      t('事故直播结算！<span class="result-title-en">SHOW WRAP</span>', "THAT'S A WRAP!");
    label('.result-onair-pill', t('● 播出结束 WRAP', '● OFF AIR'));
    label('.result-my-score-label', t('本场个人得分', 'YOUR SCORE'));
    label('.result-tab-btn[data-tab="summary"]', t('🎬 事故集锦 & 嘉宾榜', '🎬 Reel & Awards'));
    label('.result-tab-btn[data-tab="leaderboard"], .result-lb-col .result-section-label span:first-child', t('🏆 全球事故榜 TOP 10', '🏆 GLOBAL TOP 10'));
    label('.result-main-col .result-section-label:first-child span:first-child', t('📺 事故集锦 · HIGHLIGHT REEL', '📺 HIGHLIGHT REEL'));
    label('.result-tape-note', t('导播精选', 'Director’s Cut'));
    label('.highlight-reel + .result-section-label span', t('🎭 嘉宾排名 · 本场大赏', '🎭 GUEST AWARDS'));
    label('.result-replay-main', t('不算！重播！', 'REMATCH!'));
    label('.result-lobby-btn', t('回导播台', 'Lobby'));
    label('.result-dual-btn', t('双窗测联机', '2-Tab Test'));
    this.switchMedleyBtn.title = t('切换至60秒三连直播', 'Switch to the 60s medley');
    this.switchMedleyBtn.textContent = t('📺 玩60秒三连', '📺 Medley');
    this.syncInvite();

    this.rankDialog.querySelector('#rank-title')!.innerHTML = t('全球事故榜', 'GLOBAL') + ' <span>TOP 10</span>';
    this.rankDialog.querySelector('.pop-close-btn')!.setAttribute('aria-label', t('关闭排行榜', 'Close ranks'));
    this.rankDialog.querySelector('.rank-score-label')!.textContent = t('本场得分', 'Score');
    this.rankDialog.querySelector('.rank-best-label')!.textContent = t('个人最佳', 'Best');
  }

  private syncInvite(): void {
    this.inviteBtn.textContent = this.inviteState === 'copied' ? t('已复制!', 'Copied!')
      : this.inviteState === 'code' ? t('房间码 ', 'Room ') + this.roomCode : t('邀请好友', 'Invite');
  }

  private bindEvents(): void {
    this.tabSummaryBtn.addEventListener('click', () => this.setTab('summary'));
    this.tabLbBtn.addEventListener('click', () => {
      this.setTab('leaderboard');
      this.callbacks.onOpenLeaderboard?.();
    });
    this.rankDialog.querySelector('.pop-close-btn')!.addEventListener('click', () => this.closeLeaderboard());
    this.rankDialog.addEventListener('click', e => {
      if (e.target === this.rankDialog) this.closeLeaderboard();
    });
    this.overlayEl.querySelector('.result-lobby-btn')!.addEventListener('click', () => {
      this.callbacks.onReturnToLobby?.();
    });

    this.overlayEl.querySelector('.result-dual-btn')!.addEventListener('click', () => this.callbacks.onOpenDualTest());
    this.replayBtn.addEventListener('click', () => {
      this.callbacks.onReplay(this.currentMode);
    });

    this.switchMedleyBtn.addEventListener('click', () => {
      this.callbacks.onReplay('medley');
    });

    this.inviteBtn.addEventListener('click', async () => {
      try {
        await this.callbacks.onCopyInvite();
        this.inviteState = 'copied';
      } catch {
        this.inviteState = 'code';
      }
      this.syncInvite();
      if (this.inviteResetTimer !== null) {
        window.clearTimeout(this.inviteResetTimer);
      }
      this.inviteResetTimer = window.setTimeout(() => {
        this.inviteState = 'idle';
        this.syncInvite();
        this.inviteResetTimer = null;
      }, 2200);
    });

    // Clicking an unplayed standby polaroid in single-act mode lets the player jump directly to that act!
    for (const id of ACT_IDS) {
      this.reelCards[id].addEventListener('click', () => {
        if (this.reelCards[id].classList.contains('is-standby')) {
          this.callbacks.onReplay(`act${id}` as GameMode);
        }
      });
    }
  }

  public get leaderboardOpen(): boolean {
    return this.rankDialog.open;
  }

  public openLeaderboard(snapshot: ShowSnapshot): void {
    if (snapshot.isPreview || this.rankDialog.open) return;
    this.latestSnapshot = snapshot;
    this.syncStandalone(snapshot);
    this.rankDialog.showModal();
    this.callbacks.onOpenLeaderboard?.();
  }

  public closeLeaderboard(): void {
    if (this.rankDialog.open) this.rankDialog.close();
  }

  private syncStandalone(snapshot: ShowSnapshot): void {
    const score = Math.round(snapshot.seats[snapshot.mySeatId]?.score ?? 0);
    const best = Math.round(snapshot.personalBest);
    const signature = JSON.stringify([snapshot.leaderboard, score, best, snapshot.phase]);
    if (this.rankSignature === signature) return;
    this.rankSignature = signature;
    this.rankScore.textContent = snapshot.phase === 'lobby' ? '—' : String(score);
    this.rankBest.textContent = String(best);
    this.renderLeaderboard(snapshot.leaderboard, best, this.rankList);
  }

  private setTab(tab: 'summary' | 'leaderboard'): void {
    this.activeTab = tab;
    this.bodyEl.dataset.activeTab = tab;
    this.tabSummaryBtn.classList.toggle('is-active', tab === 'summary');
    this.tabLbBtn.classList.toggle('is-active', tab === 'leaderboard');
  }

  public update(snapshot: ShowSnapshot, assets: AssetBundle): void {
    this.latestSnapshot = snapshot;
    this.latestAssets = assets;
    if (this.leaderboardOpen) {
      if (snapshot.isPreview || snapshot.phase === 'result') this.closeLeaderboard();
      else this.syncStandalone(snapshot);
    }
    // Let the desk pull back and reveal the two stamped monitor freezes first.
    const shouldShow = snapshot.phase === 'result' && !snapshot.isPreview
      && snapshot.phaseElapsedMs >= ZOOM_OUT_MS;

    if (!shouldShow) {
      if (this.isVisible) {
        this.isVisible = false;
        this.overlayEl.inert = true;
        this.overlayEl.classList.remove('is-open');
        this.overlayEl.setAttribute('aria-hidden', 'true');
      }
      return;
    }

    if (!this.isVisible) {
      this.isVisible = true;
      this.overlayEl.inert = false;
      this.overlayEl.classList.add('is-open');
      this.overlayEl.setAttribute('aria-hidden', 'false');
      this.setTab('summary');
    }

    this.currentMode = snapshot.mode;
    this.roomCode = snapshot.roomCode;
    this.syncPersonalScore(snapshot);

    // Render heavy highlight canvases & seat breakdown once per matchId
    // (or if assets finish loading or highlights sync in from host)
    const highlightsSig = ACT_IDS.map((id) => {
      const h = snapshot.highlights[id];
      return h ? `${id}:${h.roundIndex}:${h.dramaScore}:${h.stampText}` : `${id}:none`;
    }).join('|');

    if (
      this.renderedMatchId !== snapshot.matchId ||
      this.renderedHighlightsSig !== highlightsSig ||
      (assets.loadedCount !== this.renderedAssetCount && assets.loadedCount > 0)
    ) {
      this.renderedMatchId = snapshot.matchId;
      this.renderedHighlightsSig = highlightsSig;
      this.renderedAssetCount = assets.loadedCount;
      this.renderFullSummary(snapshot, assets);
    }

    // Always keep leaderboard live as async network submissions return!
    const lbSig = JSON.stringify([snapshot.leaderboard, snapshot.personalBest]);
    if (lbSig !== this.lastLeaderboardSig) {
      this.lastLeaderboardSig = lbSig;
      this.renderLeaderboard(snapshot.leaderboard, snapshot.personalBest);
    }
  }

  private renderFullSummary(snapshot: ShowSnapshot, assets: AssetBundle): void {
    const modeLabels: Record<GameMode, string> = {
      medley: t('60秒三连直播 MEDLEY', '60s MEDLEY'),
      act1: t('单幕特辑 · CAM 1 河豚毕业照', 'CAM 1 · Puffer Photo'),
      act2: t('单幕特辑 · CAM 2 爷爷生日会', 'CAM 2 · Birthday Bash'),
      act3: t('单幕特辑 · CAM 3 朕要滑下去', 'CAM 3 · Royal Ride'),
    };
    this.modeTagEl.textContent = modeLabels[snapshot.mode];
    this.switchMedleyBtn.style.display = snapshot.mode === 'medley' ? 'none' : '';

    // 1. Render 3-Act Disaster Highlight Reel canvases
    for (const id of ACT_IDS) {
      const played = snapshot.mode === 'medley' || snapshot.mode === `act${id}`;
      const snap = snapshot.highlights[id];
      this.renderPolaroid(id, played, snap, snapshot, assets);
    }

    // 2. Render P1-P4 Final Scores + Comedy Awards
    this.renderSeatsAndAwards(snapshot.seats, snapshot.mySeatId, snapshot.mode);
  }

  private syncPersonalScore(snapshot: ShowSnapshot): void {
    const score = Math.round(snapshot.seats[snapshot.mySeatId]?.score ?? 0);
    const best = Math.max(score, Math.round(snapshot.personalBest));
    const high = score > 0 && score >= snapshot.personalBest;
    const badge = high ? `★ BEST ${best}` : `BEST ${best}`;
    if (this.scoreNumEl.textContent !== String(score)) this.scoreNumEl.textContent = String(score);
    if (this.bestBadgeEl.textContent !== badge) {
      this.bestBadgeEl.textContent = badge;
      this.bestBadgeEl.classList.toggle('is-new-best', high);
    }
  }

  private renderPolaroid(
    actId: ActId,
    played: boolean,
    snap: ActSnapshot | undefined,
    snapshot: ShowSnapshot,
    assets: AssetBundle
  ): void {
    const canvas = this.reelCanvases[actId];
    const card = this.reelCards[actId];
    const captionEl = this.reelCaptions[actId];

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    // Render above the displayed print size so a tilted photo retains fine ink lines.
    const w = 480;
    const h = 270;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const act = this.acts[actId];
    const title = t(act.titleZh, act.titleEn);

    if (!played) {
      card.classList.add('is-standby');
      this.drawSmpteColorBars(ctx, w, h, act.camLabel, title);
      captionEl.textContent = t(`未播出 · 点此单玩 ${title}`, `Tap to play CAM ${actId}`);
    } else {
      card.classList.remove('is-standby');
      if (snap) {
        try {
          act.renderSnapshot(ctx, w, h, snap, assets);
        } catch {
          this.drawSmpteColorBars(ctx, w, h, act.camLabel, title);
        }
        captionEl.textContent = snap.caption && isEn() !== /[\u3400-\u9fff]/.test(snap.caption)
          ? snap.caption : t(`${title} · 事故留念`, `${title} · Bloopers`);
      } else {
        // Fallback: render final state directly so Polaroid is always vibrant!
        const actState = snapshot.actStates[actId];
        if (actState) {
          try {
            act.render(
              ctx,
              w,
              h,
              actState,
              snapshot.seats,
              snapshot.mySeatId,
              16,
              snapshot.actElapsedMs,
              assets,
              'mini'
            );
          } catch {
            this.drawSmpteColorBars(ctx, w, h, act.camLabel, title);
          }
        } else {
          this.drawSmpteColorBars(ctx, w, h, act.camLabel, title);
        }
        captionEl.textContent = t(`${title} · 直播瞬间`, `${title} · Live`);
      }
      this.crt.drawCrtGlass(ctx, w, h, { isMini: true, timeSec: actId * 1.3 });
    }

    ctx.restore();
  }

  private drawSmpteColorBars(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    camLabel: string,
    titleZh: string
  ): void {
    const colors = ['#d9d6cc', '#ffd93d', '#2ae8d8', '#38d969', '#d645b8', '#e8382c', '#2957d6'];
    const bw = w / colors.length;
    for (let i = 0; i < colors.length; i++) {
      ctx.fillStyle = colors[i];
      ctx.fillRect(i * bw, 0, bw + 1, h * 0.72);
    }
    ctx.fillStyle = '#1b1817';
    ctx.fillRect(0, h * 0.72, w, h * 0.28);

    ctx.fillStyle = 'rgba(18, 14, 12, 0.82)';
    ctx.fillRect(w * 0.14, h * 0.3, w * 0.72, h * 0.34);
    ctx.strokeStyle = '#ffd43b';
    ctx.lineWidth = 2;
    ctx.strokeRect(w * 0.14, h * 0.3, w * 0.72, h * 0.34);

    ctx.fillStyle = '#fffef2';
    ctx.font = '900 14px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${camLabel} · ${titleZh}`, w * 0.5, h * 0.43, w * 0.68);
    ctx.fillStyle = '#ffd43b';
    ctx.font = '700 11px monospace';
    ctx.fillText('CLICK TO BROADCAST', w * 0.5, h * 0.56);
  }

  private computeComedyAwards(seats: SeatMeta[]): Map<number, ComedyAward> {
    const awards = new Map<number, ComedyAward>();
    if (!seats.length) return awards;

    // 1. 最佳上镜 MVP (highest total score)
    const byScore = [...seats].sort((a, b) => b.score - a.score);
    awards.set(byScore[0].seatId, { label: t('👑 最佳上镜 MVP', '👑 Showstopper MVP'), tone: 'gold' });

    // 2. 事故制造机 (highest failCount among remaining, or overall if failCount > 0)
    const remAfterMvp = seats.filter((s) => !awards.has(s.seatId));
    const byFail = [...remAfterMvp].sort((a, b) => b.stats.failCount - a.stats.failCount);
    if (byFail[0] && byFail[0].stats.failCount > 0) {
      awards.set(byFail[0].seatId, { label: t('💥 事故制造机', '💥 Chaos Gremlin'), tone: 'crimson' });
    }

    // 3. 全场最膨胀 (highest bigCount among remaining)
    const remForBig = seats.filter((s) => !awards.has(s.seatId));
    const byBig = [...remForBig].sort((a, b) => b.stats.bigCount - a.stats.bigCount);
    if (byBig[0] && byBig[0].stats.bigCount > 0) {
      awards.set(byBig[0].seatId, { label: t('🐡 全场最膨胀', '🐡 Biggest Ego'), tone: 'violet' });
    }

    // 4. 全班最懂事 (highest rescueCount + perfectCount among remaining)
    const remForRescue = seats.filter((s) => !awards.has(s.seatId));
    const byRescue = [...remForRescue].sort(
      (a, b) =>
        b.stats.rescueCount +
        b.stats.perfectCount -
        (a.stats.rescueCount + a.stats.perfectCount)
    );
    if (byRescue[0]) {
      const helped = byRescue[0].stats.rescueCount + byRescue[0].stats.perfectCount;
      awards.set(
        byRescue[0].seatId,
        helped > 0
          ? { label: t('🛡️ 全班最懂事', '🛡️ Team Saver'), tone: 'mint' }
          : { label: t('🍿 淡定吃瓜王', '🍿 Cool as Ice'), tone: 'mint' }
      );
    }

    // Ensure every remaining seat gets a funny variety-show title!
    const fallbacks: ComedyAward[] = [
      { label: t('⚡ 极速手抖王', '⚡ Speed Tapper'), tone: 'crimson' },
      { label: t('🎤 特邀气氛组', '🎤 Hype Crew'), tone: 'violet' },
      { label: t('📺 深夜打工人', '📺 Night Owl'), tone: 'mint' },
    ];
    let fbIdx = 0;
    for (const s of seats) {
      if (!awards.has(s.seatId)) {
        awards.set(s.seatId, fallbacks[fbIdx % fallbacks.length]);
        fbIdx++;
      }
    }

    return awards;
  }

  private renderSeatsAndAwards(seats: SeatMeta[], mySeatId: number, mode: GameMode): void {
    const awards = this.computeComedyAwards(seats);
    const sorted = [...seats].sort((a, b) => b.score - a.score);

    this.seatListEl.innerHTML = sorted
      .map((seat, idx) => {
        const isMe = seat.seatId === mySeatId;
        const award = awards.get(seat.seatId);
        const hat = HAT_ICONS[seat.avatar.hatId] || '🎓';
        const glasses = GLASSES_LABELS[seat.avatar.glassesId] || '';
        const roleTag = isMe ? 'YOU' : seat.isBot ? 'AI' : 'LIVE';
        const actBreakdown =
          mode === 'medley'
            ? `<span class="seat-acts">C1 ${Math.round(seat.actScores[0])} · C2 ${Math.round(seat.actScores[1])} · C3 ${Math.round(seat.actScores[2])}</span>`
            : '';

        return `
          <div class="result-seat-row ${isMe ? 'is-me' : ''}" style="--seat-color:${escapeHtml(seat.color)}">
            <div class="result-seat-rank">#${idx + 1}</div>
            <div class="result-seat-avatar" style="background:${escapeHtml(seat.color)}">
              <span class="seat-av-hat">${hat}</span>
              <span class="seat-av-sym">${escapeHtml(seat.symbol)}${glasses}</span>
            </div>
            <div class="result-seat-info">
              <div class="result-seat-top">
                <span class="result-seat-name">${escapeHtml(seat.name)}</span>
                <span class="result-role-pill ${isMe ? 'is-you' : seat.isBot ? 'is-bot' : 'is-human'}">${roleTag}</span>
                ${
                  award
                    ? `<span class="comedy-award-pill tone-${award.tone}">${escapeHtml(award.label)}</span>`
                    : ''
                }
              </div>
              ${actBreakdown}
            </div>
            <div class="result-seat-score">${Math.round(seat.score)}</div>
          </div>
        `;
      })
      .join('');
  }

  private renderLeaderboard(rows: LeaderboardRow[], personalBest: number, list = this.leaderboardListEl): void {
    if (!rows || rows.length === 0) {
      list.innerHTML = `
        <div class="lb-empty">
          <div class="lb-empty-icon">📡</div>
          <div class="lb-empty-text">${t('正在同步全球榜单', 'Syncing global ranks…')}</div>
          <div class="lb-empty-sub">${t('个人历史最高', 'Personal best')} ${Math.round(personalBest)} ${t('分', 'pts')}</div>
        </div>
      `;
      return;
    }

    list.innerHTML = rows
      .slice(0, 10)
      .map((row) => {
        const medal =
          row.rank === 1 ? '🥇' : row.rank === 2 ? '🥈' : row.rank === 3 ? '🥉' : `#${row.rank}`;
        return `
          <div class="lb-row ${row.isMe ? 'is-me' : ''} ${row.rank <= 3 ? 'is-top3' : ''}">
            <span class="lb-rank">${medal}</span>
            <span class="lb-name">${escapeHtml(row.name)}${row.isMe ? ' (YOU)' : ''}</span>
            <span class="lb-score">${Math.round(row.score)}</span>
          </div>
        `;
      })
      .join('');
  }

  public destroy(): void {
    this.unsubscribeLang();
    if (this.inviteResetTimer !== null) {
      window.clearTimeout(this.inviteResetTimer);
      this.inviteResetTimer = null;
    }
    this.closeLeaderboard();
    this.rankDialog.remove();
    this.overlayEl.remove();
  }
}
