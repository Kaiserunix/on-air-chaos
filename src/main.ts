import type { ActId, ActModule } from './engine/types';
import { createEmptyAssetBundle, loadAssets } from './engine/assets';
import { SoundEngine } from './engine/audio';
import { GameDirector } from './engine/director';
import { act1Puffer } from './acts/act1Puffer';
import { act2Birthday } from './acts/act2Birthday';
import { act3Sedan } from './acts/act3Sedan';
import { ConsoleShell } from './ui/ConsoleShell';

function bootstrap(): void {
  const root = document.getElementById('app');
  if (!root) return;

  const isPreview = (() => {
    try {
      return new URLSearchParams(window.location.search).get('iuiu_preview') === '1';
    } catch {
      return false;
    }
  })();

  const acts: Record<ActId, ActModule> = {
    1: act1Puffer,
    2: act2Birthday,
    3: act3Sedan,
  };

  // Start immediately with empty bundle (all acts render crisp rubber-hose Canvas fallbacks on frame 0!)
  const initialAssets = createEmptyAssetBundle();
  const audio = new SoundEngine({ isPreview });
  const director = new GameDirector(acts, initialAssets, audio);
  const shell = new ConsoleShell(root, acts, director.getCallbacks());

  director.attachShell(shell);
  director.start();

  // Stream in art assets asynchronously so time-to-playable is < 1 second
  void loadAssets()
    .then((bundle) => {
      director.setAssets(bundle);
    })
    .catch(() => {
      // Fallbacks remain active even if any asset fails to load
    });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap, { once: true });
} else {
  bootstrap();
}
