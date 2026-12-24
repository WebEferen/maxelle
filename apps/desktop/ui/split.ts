/** How a conversation shares the window with the document, the page or the computer beside it. */
export const splitFrom = 1080;

const preference = 'maxelle.split.chat';
const usual = 400;
const chatLeast = 340;
const paneLeast = 440;
const step = 24;

function saved(): number {
  try {
    return Number(localStorage.getItem(preference)) || usual;
  } catch {
    return usual;
  }
}
let wanted = saved();

let handle: HTMLElement | undefined;

/** The width of the conversation: the one the person chose, as far as the window allows it. */
export function chatWidth(side: number): number {
  const most = Math.max(chatLeast, innerWidth - side - paneLeast);
  const width = Math.round(Math.min(most, Math.max(chatLeast, wanted)));
  handle ??= makeHandle();
  handle.ariaValueMin = String(chatLeast);
  handle.ariaValueMax = String(most);
  handle.ariaValueNow = String(width);
  handle.ariaValueText = `Conversation ${width} pixels wide`;
  return width;
}

function choose(width: number): void {
  wanted = width;
  // The panes and the editors inside them lay themselves out as after a change of the window.
  dispatchEvent(new Event('resize'));
}
function keep(): void {
  wanted = Number(handle!.ariaValueNow);
  try {
    localStorage.setItem(preference, String(wanted));
  } catch {
    // The width still holds until the app closes.
  }
}

function makeHandle(): HTMLElement {
  const made = document.createElement('div');
  made.className = 'split-handle';
  made.role = 'separator';
  made.tabIndex = 0;
  made.ariaLabel = 'Width of the conversation';
  made.ariaOrientation = 'vertical';
  let grabbed: { x: number; width: number } | undefined;
  let next: number | undefined;
  // Without this the words of the conversation are selected on the way.
  made.addEventListener('mousedown', (event) => event.preventDefault());
  made.addEventListener('pointerdown', (event) => {
    if (event.button) return;
    made.setPointerCapture(event.pointerId);
    grabbed = { x: event.clientX, width: Number(made.ariaValueNow) };
    made.toggleAttribute('data-held', true);
  });
  made.addEventListener('pointermove', (event) => {
    if (!grabbed) return;
    const waiting = next !== undefined;
    next = grabbed.width + event.clientX - grabbed.x;
    if (waiting) return;
    requestAnimationFrame(() => {
      if (next !== undefined) choose(next);
      next = undefined;
    });
  });
  made.addEventListener('lostpointercapture', () => {
    if (!grabbed) return;
    grabbed = undefined;
    made.removeAttribute('data-held');
    if (next !== undefined) choose(next);
    next = undefined;
    keep();
  });
  made.addEventListener('dblclick', () => {
    choose(usual);
    keep();
  });
  made.addEventListener('keydown', (event) => {
    const now = Number(made.ariaValueNow);
    const width = {
      ArrowLeft: now - step,
      ArrowRight: now + step,
      Home: chatLeast,
      End: Number(made.ariaValueMax),
    }[event.key];
    if (width === undefined) return;
    event.preventDefault();
    choose(width);
    keep();
  });
  const region = document.createElement('section');
  region.ariaLabel = 'Window layout';
  region.append(made);
  document.body.append(region);
  return made;
}
