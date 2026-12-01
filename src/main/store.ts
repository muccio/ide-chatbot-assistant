import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DEFAULT_CONFIG, DEFAULT_PRESETS, DEFAULT_PROVIDERS } from '../shared/defaults';
import { clampOpacity } from '../shared/layoutMath';
import {
  AppConfig,
  ChatbotProvider,
  GuiSettings,
  GuiSettingsPatch,
  OperatingPreset,
  SessionSettings,
  WindowSettings,
} from '../shared/types';
import { normalizeChatbotUrl } from '../shared/urlUtils';

function cloneDefaults(): AppConfig {
  return JSON.parse(JSON.stringify(DEFAULT_CONFIG)) as AppConfig;
}

function sanitizeHexColor(value: unknown, fallback: string): string {
  if (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value.trim())) {
    return value.trim().toLowerCase();
  }
  return fallback;
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, num));
}

/**
 * Persists application configuration, chatbot providers, operating presets, GUI theme, and window/session state as JSON.
 */
export class ConfigStore {
  private readonly filePath: string;
  private config: AppConfig;

  constructor(filePath: string) {
    this.filePath = filePath;
    this.config = this.loadFromDisk();
  }

  private loadFromDisk(): AppConfig {
    const base = cloneDefaults();
    if (!existsSync(this.filePath)) {
      return base;
    }

    try {
      const raw = readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<AppConfig>;

      const customProviders = Array.isArray(parsed.providers)
        ? parsed.providers.filter((p) => p && !p.builtIn && typeof p.id === 'string' && typeof p.url === 'string')
        : [];

      const presets =
        Array.isArray(parsed.presets) && parsed.presets.length > 0
          ? parsed.presets
          : DEFAULT_PRESETS;

      const mergedWindow: WindowSettings = {
        ...base.window,
        ...(parsed.window ?? {}),
        opacity: clampOpacity(parsed.window?.opacity ?? base.window.opacity),
        sidebarWidth: Math.round(clampNumber(parsed.window?.sidebarWidth, 260, 520, base.window.sidebarWidth)),
        bounds: {
          ...base.window.bounds,
          ...(parsed.window?.bounds ?? {}),
        },
      };

      const mergedSession: SessionSettings = {
        ...base.session,
        ...(parsed.session ?? {}),
        minClipboardChars: Math.round(
          clampNumber(parsed.session?.minClipboardChars, 0, 500, base.session.minClipboardChars),
        ),
        maxClipboardHistory: Math.round(
          clampNumber(parsed.session?.maxClipboardHistory, 3, 50, base.session.maxClipboardHistory),
        ),
      };

      const rawColors = parsed.gui?.colors;
      const mergedGui: GuiSettings = {
        colors: {
          presetName:
            typeof rawColors?.presetName === 'string' && rawColors.presetName.trim()
              ? rawColors.presetName.trim()
              : base.gui.colors.presetName,
          bg: sanitizeHexColor(rawColors?.bg, base.gui.colors.bg),
          surface: sanitizeHexColor(rawColors?.surface, base.gui.colors.surface),
          surface2: sanitizeHexColor(rawColors?.surface2, base.gui.colors.surface2),
          border: sanitizeHexColor(rawColors?.border, base.gui.colors.border),
          text: sanitizeHexColor(rawColors?.text, base.gui.colors.text),
          muted: sanitizeHexColor(rawColors?.muted, base.gui.colors.muted),
          accent: sanitizeHexColor(rawColors?.accent, base.gui.colors.accent),
        },
        uiFontSize: clampNumber(parsed.gui?.uiFontSize, 11, 15, base.gui.uiFontSize),
        codeFontSize: clampNumber(parsed.gui?.codeFontSize, 10, 16, base.gui.codeFontSize),
        visibleOnAllWorkspaces:
          typeof parsed.gui?.visibleOnAllWorkspaces === 'boolean'
            ? parsed.gui.visibleOnAllWorkspaces
            : base.gui.visibleOnAllWorkspaces,
      };

      return {
        activeProviderId: parsed.activeProviderId ?? base.activeProviderId,
        activeUrl: parsed.activeUrl ?? base.activeUrl,
        providers: [...DEFAULT_PROVIDERS, ...customProviders],
        activePresetId: parsed.activePresetId ?? presets[0].id,
        presets,
        session: mergedSession,
        window: mergedWindow,
        gui: mergedGui,
      };
    } catch {
      return base;
    }
  }

  private save(): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    writeFileSync(this.filePath, JSON.stringify(this.config, null, 2), 'utf8');
  }

  getFilePath(): string {
    return this.filePath;
  }

  getConfig(): AppConfig {
    return JSON.parse(JSON.stringify(this.config)) as AppConfig;
  }

  setActiveTarget(url: string, providerId?: string): AppConfig {
    this.config.activeUrl = url;
    if (providerId !== undefined) {
      this.config.activeProviderId = providerId;
    }
    this.save();
    return this.getConfig();
  }

  addCustomProvider(name: string, rawUrl: string): ChatbotProvider | null {
    const cleanName = name.trim();
    const normalizedUrl = normalizeChatbotUrl(rawUrl);
    if (!cleanName || !normalizedUrl) {
      return null;
    }

    const provider: ChatbotProvider = {
      id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName,
      url: normalizedUrl,
      builtIn: false,
    };

    this.config.providers.push(provider);
    this.save();
    return provider;
  }

  removeProvider(id: string): boolean {
    const target = this.config.providers.find((p) => p.id === id);
    if (!target || target.builtIn) {
      return false;
    }

    this.config.providers = this.config.providers.filter((p) => p.id !== id);
    if (this.config.activeProviderId === id) {
      this.config.activeProviderId = DEFAULT_PROVIDERS[0].id;
      this.config.activeUrl = DEFAULT_PROVIDERS[0].url;
    }
    this.save();
    return true;
  }

  setActivePreset(presetId: string): AppConfig {
    if (this.config.presets.some((p) => p.id === presetId)) {
      this.config.activePresetId = presetId;
      this.save();
    }
    return this.getConfig();
  }

  upsertPreset(preset: OperatingPreset): OperatingPreset {
    const sanitized: OperatingPreset = {
      ...preset,
      id: preset.id.trim() || `preset-${Date.now().toString(36)}`,
      name: preset.name.trim() || 'Preset Personalizzato',
    };

    const existingIdx = this.config.presets.findIndex((p) => p.id === sanitized.id);
    if (existingIdx >= 0) {
      this.config.presets[existingIdx] = sanitized;
    } else {
      this.config.presets.push(sanitized);
    }

    this.config.activePresetId = sanitized.id;
    this.save();
    return sanitized;
  }

  deletePreset(presetId: string): boolean {
    if (this.config.presets.length <= 1) {
      return false;
    }
    const next = this.config.presets.filter((p) => p.id !== presetId);
    if (next.length === this.config.presets.length) {
      return false;
    }
    this.config.presets = next;
    if (this.config.activePresetId === presetId) {
      this.config.activePresetId = next[0].id;
    }
    this.save();
    return true;
  }

  updateSessionSettings(patch: Partial<SessionSettings>): AppConfig {
    this.config.session = {
      ...this.config.session,
      ...patch,
      zoomFactor: clampNumber(patch.zoomFactor, 0.6, 1.8, this.config.session.zoomFactor),
      clipboardPollIntervalMs: Math.round(
        clampNumber(patch.clipboardPollIntervalMs, 150, 5000, this.config.session.clipboardPollIntervalMs),
      ),
      minClipboardChars: Math.round(
        clampNumber(patch.minClipboardChars, 0, 500, this.config.session.minClipboardChars),
      ),
      maxClipboardHistory: Math.round(
        clampNumber(patch.maxClipboardHistory, 3, 50, this.config.session.maxClipboardHistory),
      ),
    };
    this.save();
    return this.getConfig();
  }

  updateWindowSettings(patch: Partial<WindowSettings>): AppConfig {
    this.config.window = {
      ...this.config.window,
      ...patch,
      opacity: clampOpacity(patch.opacity ?? this.config.window.opacity),
      sidebarWidth: Math.round(
        clampNumber(patch.sidebarWidth, 260, 520, this.config.window.sidebarWidth),
      ),
      bounds: {
        ...this.config.window.bounds,
        ...(patch.bounds ?? {}),
      },
    };
    this.save();
    return this.getConfig();
  }

  updateGuiSettings(patch: GuiSettingsPatch): AppConfig {
    const prev = this.config.gui;
    const nextColors = patch.colors
      ? {
          presetName:
            typeof patch.colors.presetName === 'string' && patch.colors.presetName.trim()
              ? patch.colors.presetName.trim()
              : prev.colors.presetName,
          bg: sanitizeHexColor(patch.colors.bg, prev.colors.bg),
          surface: sanitizeHexColor(patch.colors.surface, prev.colors.surface),
          surface2: sanitizeHexColor(patch.colors.surface2, prev.colors.surface2),
          border: sanitizeHexColor(patch.colors.border, prev.colors.border),
          text: sanitizeHexColor(patch.colors.text, prev.colors.text),
          muted: sanitizeHexColor(patch.colors.muted, prev.colors.muted),
          accent: sanitizeHexColor(patch.colors.accent, prev.colors.accent),
        }
      : prev.colors;

    this.config.gui = {
      colors: nextColors,
      uiFontSize: clampNumber(patch.uiFontSize, 11, 15, prev.uiFontSize),
      codeFontSize: clampNumber(patch.codeFontSize, 10, 16, prev.codeFontSize),
      visibleOnAllWorkspaces:
        typeof patch.visibleOnAllWorkspaces === 'boolean'
          ? patch.visibleOnAllWorkspaces
          : prev.visibleOnAllWorkspaces,
    };
    this.save();
    return this.getConfig();
  }

  resetGuiSettings(): AppConfig {
    const defaults = cloneDefaults();
    this.config.gui = defaults.gui;
    this.config.window.sidebarWidth = defaults.window.sidebarWidth;
    this.save();
    return this.getConfig();
  }
}
