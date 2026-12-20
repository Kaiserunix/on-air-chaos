import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';

interface IuiuBuildConfig {
  projectId: string;
  publishableKey: string;
  endpoint: string;
}

function loadIuiuBuildConfig(): IuiuBuildConfig {
  const fallback: IuiuBuildConfig = {
    projectId: '',
    publishableKey: '',
    endpoint: 'https://11i.xyz',
  };
  try {
    const cfgPath = path.resolve(process.cwd(), 'iuiu.config.json');
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Record<string, unknown>;
    const projectId = typeof parsed.projectId === 'string' ? parsed.projectId.trim() : '';
    const publishableKey =
      typeof parsed.publishableKey === 'string' && parsed.publishableKey.trim().startsWith('pk_')
        ? parsed.publishableKey.trim()
        : '';
    const endpoint =
      typeof parsed.endpoint === 'string' && parsed.endpoint.trim()
        ? parsed.endpoint.trim()
        : 'https://11i.xyz';
    return { projectId, publishableKey, endpoint };
  } catch {
    return fallback;
  }
}

const iuiuCfg = loadIuiuBuildConfig();

export default defineConfig({
  base: './',
  define: {
    'import.meta.env.VITE_IUIU_PROJECT_ID': JSON.stringify(
      process.env.VITE_IUIU_PROJECT_ID || iuiuCfg.projectId
    ),
    'import.meta.env.VITE_IUIU_KEY': JSON.stringify(
      process.env.VITE_IUIU_KEY || iuiuCfg.publishableKey
    ),
    'import.meta.env.VITE_IUIU_ENDPOINT': JSON.stringify(
      process.env.VITE_IUIU_ENDPOINT || iuiuCfg.endpoint
    ),
  },
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    sourcemap: false,
    target: 'es2022',
  },
  server: {
    port: 5173,
    host: true,
  },
});
