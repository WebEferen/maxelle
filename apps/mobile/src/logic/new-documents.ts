import type { IconName } from '../../../../packages/design-system/icons.js';
import type { KindId } from './editor-bridge.js';

/** The names and texts of apps/desktop/ui/kinds.ts, which a test keeps the same. */
export const newKinds: readonly { id: KindId; name: string; about: string; icon: IconName }[] = [
  {
    id: 'document',
    name: 'Document',
    about: 'Letters, contracts and reports, like in Word',
    icon: 'documents',
  },
  { id: 'sheet', name: 'Spreadsheet', about: 'Tables and formulas, like in Excel', icon: 'table' },
  { id: 'slides', name: 'Presentation', about: 'Slides to show in full screen', icon: 'play' },
  { id: 'canvas', name: 'Canvas', about: 'A free board for layouts and sketches', icon: 'image' },
  { id: 'web', name: 'Web page', about: 'HTML with a live preview', icon: 'browser' },
  { id: 'text', name: 'Text', about: 'Notes and pages in Markdown', icon: 'note' },
];

const endings: Record<string, KindId> = {
  docx: 'document',
  xlsx: 'sheet',
  csv: 'sheet',
  maxslides: 'slides',
  pptx: 'slides',
  maxcanvas: 'canvas',
  html: 'web',
  md: 'text',
  txt: 'text',
};

/** The kind that opens a file of this name, or nothing when none does. */
export const kindOfName = (name: string): KindId | undefined =>
  endings[name.slice(name.lastIndexOf('.') + 1).toLowerCase()];
