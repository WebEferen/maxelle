interface Point {
  x: number;
  y: number;
}
type Curve = [Point, Point, Point, Point];

const lasts = [2400, 2800, 4600, 5200, 3200];
/** Which lines carry dots in each step, and how long after its start. */
const flows: readonly (readonly { line: number; after: number }[])[] = [
  [{ line: 0, after: 500 }],
  [
    { line: 1, after: 200 },
    { line: 2, after: 200 },
  ],
  [],
  [
    { line: 3, after: 300 },
    { line: 4, after: 2700 },
  ],
  [
    { line: 5, after: 0 },
    { line: 6, after: 0 },
  ],
];
const dots = 110;

const on = ([a, b, c, d]: Curve, t: number): Point => {
  const s = 1 - t;
  const [i, j, k, l] = [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t];
  return { x: i * a.x + j * b.x + k * c.x + l * d.x, y: i * a.y + j * b.y + k * c.y + l * d.y };
};

/** Plays the scene once when it comes into view. Each step can also be opened by hand. */
export function playTeam(section: HTMLElement, still: MediaQueryList): void {
  const stage = section.querySelector<HTMLElement>('.crew')!;
  const canvas = stage.querySelector('canvas')!;
  const pen = canvas.getContext('2d')!;
  const steps = [...section.querySelectorAll<HTMLButtonElement>('.crew-steps button')];
  const toggle = section.querySelector<HTMLButtonElement>('.crew-toggle')!;
  const typed = [...stage.querySelectorAll<HTMLElement>('[data-type]')].map((element) => {
    const text = element.textContent!.trim().replace(/\s+/g, ' ');
    const shown = document.createElement('span');
    const rest = document.createElement('span');
    rest.className = 'crew-rest';
    element.replaceChildren(shown, rest);
    return { text, shown, rest, step: Number(element.dataset.type) };
  });
  let curves: Curve[] = [];
  let writers: (Point & { r: number })[] = [];
  let step = steps.length - 1;
  let spent = lasts[step]!;
  let playing = false;
  let single = false;
  let visible = false;
  let started = false;
  let frame = 0;
  let last = 0;

  function measure(): void {
    const box = stage.getBoundingClientRect();
    const scale = Math.min(devicePixelRatio, 2);
    canvas.width = Math.round(box.width * scale);
    canvas.height = Math.round(box.height * scale);
    pen.setTransform(scale, 0, 0, scale, 0, 0);
    const at = (name: string, x: number, y: number): Point => {
      const part = stage.querySelector(name)!.getBoundingClientRect();
      return {
        x: part.left - box.left + part.width * x,
        y: part.top - box.top + part.height * y,
      };
    };
    const falling = (from: Point, to: Point): Curve => {
      const middle = (from.y + to.y) / 2;
      return [from, { x: from.x, y: middle }, { x: to.x, y: middle }, to];
    };
    const [mira, niko] = [at('.crew-mira img', 0.5, 0.08), at('.crew-niko img', 0.5, 0.08)];
    const [left, right] = [at('.crew-maxelle img', 0.1, 0.55), at('.crew-maxelle img', 0.9, 0.55)];
    const leaving = (from: Point, to: Point): Curve => [
      from,
      { x: (from.x + to.x) / 2, y: from.y },
      { x: to.x, y: (from.y + to.y) / 2 },
      to,
    ];
    const [miraSide, nikoSide] = [at('.crew-mira img', 0.92, 0.5), at('.crew-niko img', 0.08, 0.5)];
    // Beside the bubbles a question passes above them and its answer below; stacked, both bow.
    const [over, under] = [at('.crew-talk', 0.5, 0).y - 12, at('.crew-talk', 0.5, 1).y + 12];
    const beside = over < at('.crew-mira p', 0.5, 1).y;
    const across = (from: Point, to: Point, through: number): Curve => {
      const y = (through - from.y / 4) / 0.75;
      return [
        from,
        { x: from.x + (to.x - from.x) * 0.2, y },
        { x: from.x + (to.x - from.x) * 0.8, y },
        to,
      ];
    };
    writers = ['.crew-mira img', '.crew-niko img'].map((name) => {
      const centre = at(name, 0.5, 0.5);
      return { ...centre, r: (centre.x - at(name, 0, 0).x) * 1.12 };
    });
    const answer = at('.crew-answer', 0.5, 0);
    curves = [
      falling(at('.crew-ask', 0.5, 1), at('.crew-maxelle img', 0.55, 0.04)),
      leaving(left, mira),
      leaving(right, niko),
      across(miraSide, nikoSide, beside ? over : miraSide.y - 14),
      across(nikoSide, miraSide, beside ? under : miraSide.y + 14),
      falling(at('.crew-mira p', 0.5, 1.1), { x: answer.x - 14, y: answer.y }),
      falling(at('.crew-niko p', 0.5, 1.1), { x: answer.x + 14, y: answer.y }),
    ];
    draw();
  }

  function draw(): void {
    pen.clearRect(0, 0, canvas.width, canvas.height);
    curves.forEach((curve, index) => {
      const used = flows.findIndex((flow) => flow.some(({ line }) => line === index));
      if (used > step) return;
      pen.fillStyle = 'rgb(255 255 255 / 20%)';
      const flow = flows[used]!.find(({ line }) => line === index)!;
      const reach = used < step ? 1 : Math.min(Math.max((spent - flow.after) / 900, 0), 1);
      for (let t = 0; t <= reach; t += 0.016) {
        const { x, y } = on(curve, t);
        pen.fillRect(x - 0.75, y - 0.75, 1.5, 1.5);
      }
    });
    if (still.matches) return;
    if (step === 2)
      for (const { x, y, r } of writers)
        for (let i = 0; i < 64; i++) {
          const turn = spent / 900 - i * 0.045;
          const fade = Math.min(spent / 500, (lasts[2]! - spent) / 500, 1) * (1 - i / 64);
          const far = r + Math.sin(i * 2.4) * 5;
          pen.fillStyle = `rgb(255 255 255 / ${Math.max(fade * 0.9, 0).toFixed(2)})`;
          pen.fillRect(x + Math.cos(turn) * far, y + Math.sin(turn) * far * 0.96, 1.7, 1.7);
        }
    for (const { line, after } of flows[step]!) {
      const age = spent - after;
      for (let i = 0; i < dots; i++) {
        const t = (age - i * 9) / 1100;
        if (t <= 0 || t >= 1) continue;
        const { x, y } = on(curves[line]!, 1 - (1 - t) ** 2);
        const spread = 11 * Math.sin(t * Math.PI) * (1 - i / dots / 2);
        const turn = i * 2.4 + t * 5;
        const size = i % 9 ? 1.6 : 2.6;
        pen.fillStyle = `rgb(255 255 255 / ${(0.95 - (0.7 * i) / dots).toFixed(2)})`;
        pen.fillRect(x + Math.cos(turn) * spread, y + Math.sin(turn) * spread, size, size);
      }
    }
  }

  function show(): void {
    section.dataset.step = String(step + 1);
    stage.toggleAttribute('data-replied', step > 3 || (step === 3 && spent > 3700));
    steps.forEach((button, index) => {
      if (index === step) button.setAttribute('aria-current', 'step');
      else button.removeAttribute('aria-current');
      const part = index < step ? 1 : index > step ? 0 : Math.min(spent / lasts[index]!, 1);
      button.style.setProperty('--done', part.toFixed(3));
    });
    for (const { text, shown, rest, step: from } of typed) {
      const part = step > from ? 1 : step < from ? 0 : (spent - 250) / (lasts[from]! - 1100);
      const count = Math.round(text.length * Math.min(Math.max(part, 0), 1));
      if (shown.textContent.length === count) continue;
      shown.textContent = text.slice(0, count);
      rest.textContent = text.slice(count);
    }
    toggle.textContent = playing
      ? 'Pause'
      : step === 4 && spent >= lasts[4]!
        ? 'Play again'
        : 'Play';
    draw();
  }

  function tick(now: number): void {
    frame = 0;
    if (!playing || !visible) return;
    spent += Math.min(now - last, 60);
    last = now;
    if (spent >= lasts[step]!) {
      if (single || step === lasts.length - 1) {
        spent = lasts[step]!;
        playing = false;
      } else {
        step++;
        spent = 0;
      }
    }
    show();
    if (playing) frame = requestAnimationFrame(tick);
  }
  function run(): void {
    if (frame || !playing || !visible) return;
    last = performance.now();
    frame = requestAnimationFrame(tick);
  }
  function open(index: number, one: boolean): void {
    started = true;
    single = one;
    step = index;
    spent = still.matches ? lasts[index]! : 0;
    playing = !still.matches;
    show();
    run();
  }

  steps.forEach((button, index) => button.addEventListener('click', () => open(index, true)));
  toggle.addEventListener('click', () => {
    if (playing) playing = false;
    else if (spent >= lasts[step]!) return open(step === 4 ? 0 : step + 1, false);
    else {
      playing = true;
      single = false;
    }
    show();
    run();
  });
  const settle = () => {
    toggle.hidden = still.matches;
    if (still.matches) {
      playing = false;
      spent = lasts[step]!;
    }
    show();
  };
  still.addEventListener('change', settle);
  new ResizeObserver(measure).observe(stage);
  new IntersectionObserver(
    ([entry]) => {
      visible = entry!.isIntersecting;
      if (visible && !started && !still.matches) open(0, false);
      run();
    },
    { threshold: 0.4 },
  ).observe(stage);
  if (!still.matches) {
    step = 0;
    spent = 0;
  }
  section.setAttribute('data-ready', '');
  settle();
}
