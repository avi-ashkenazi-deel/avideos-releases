import type { FontProject } from '../core/glyph';

/**
 * Things that replace or fill the open font, registered by the panels that
 * own them (the header and the Add letters panel) so the start screen can use
 * them without reaching into those panels.
 */
export const fontActions: {
  /** show this project in the editor (does not touch the library) */
  openProject?: (p: FontProject) => void;
  /** show a font that is not in My fonts (blank, sample, from a file); it becomes the unsaved work a reload brings back */
  openUnsaved?: (p: FontProject) => void;
  /** offer to save unsaved work before the open font is replaced; false = the user backed out */
  leaveCurrent?: (why: string) => Promise<boolean>;
  /** a FontLab .json file becomes the open font */
  openJsonFile?: (f: File) => Promise<boolean>;
  /** letters from a .ttf / .otf / .woff / .woff2 go into the open font */
  importFontFile?: (f: File) => Promise<void>;
  /** a photo or video of letters: opens the tracing dialog */
  importImage?: (f: File) => void;
  /** the "My fonts" dialog */
  openLibrary?: () => void;
} = {};

export type FileKind = 'project' | 'font' | 'image' | null;

/** What a dropped or picked file is, by its name and type. */
export function fileKind(name: string, type = ''): FileKind {
  const n = name.toLowerCase();
  if (n.endsWith('.json') || type === 'application/json') return 'project';
  if (/\.(ttf|otf|woff2?)$/.test(n) || /^font\//.test(type)) return 'font';
  if (/^(image|video)\//.test(type) || /\.(png|jpe?g|gif|webp|heic|bmp|mp4|mov|webm)$/.test(n)) return 'image';
  return null;
}
