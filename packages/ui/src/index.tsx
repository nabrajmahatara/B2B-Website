import { useEffect, useId, useRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';

const cx = (...c: (string | false | undefined | null)[]) => c.filter(Boolean).join(' ');

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost';
const variants: Record<Variant, string> = {
  primary: 'bg-ink text-paper hover:bg-ink/85',
  secondary: 'bg-white text-ink ring-1 ring-line hover:bg-paper',
  danger: 'bg-white text-red-700 ring-1 ring-red-200 hover:bg-red-50',
  ghost: 'text-ink hover:bg-ink/5',
};
export function Button({ variant = 'primary', className, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      {...p}
      className={cx(
        'inline-flex h-9 items-center justify-center gap-2 rounded-md px-3.5 text-sm font-medium transition-colors',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-50',
        variants[variant], className,
      )}
    />
  );
}

const control = 'rounded-md border border-line bg-white px-3 text-sm text-ink placeholder:text-ink/40 focus:border-accent focus:outline-2 focus:outline-accent/30 aria-invalid:border-red-500';

/** Label + control + hint/error, wired with ids so screen readers announce the error. */
export function Field({ label, error, hint, children }: { label: string; error?: string; hint?: string; children: (id: string, describedBy?: string) => ReactNode }) {
  const id = useId();
  const msgId = error || hint ? `${id}-msg` : undefined;
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium text-ink">{label}</label>
      {children(id, msgId)}
      {(error || hint) && <p id={msgId} className={cx('text-xs', error ? 'text-red-700' : 'text-ink/60')}>{error || hint}</p>}
    </div>
  );
}
// Full width unless the caller sets its own width (two width classes would fight over which one wins).
const width = (className?: string) => (/(^|\s)w-/.test(className ?? '') ? '' : 'w-full');
export const Input = ({ className, ...p }: InputHTMLAttributes<HTMLInputElement>) => <input {...p} className={cx(control, width(className), 'h-9', className)} />;
export const Textarea = ({ className, ...p }: TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea {...p} className={cx(control, width(className), 'py-2', className)} />;
export const Select = ({ className, ...p }: SelectHTMLAttributes<HTMLSelectElement>) => <select {...p} className={cx(control, width(className), 'h-9', className)} />;

export const Card = ({ className, children }: { className?: string; children: ReactNode }) => (
  <div className={cx('rounded-lg border border-line bg-white', className)}>{children}</div>
);

const tones = { neutral: 'bg-ink/5 text-ink/70', green: 'bg-emerald-50 text-emerald-800', amber: 'bg-amber-50 text-amber-800', red: 'bg-red-50 text-red-800' };
export const Badge = ({ tone = 'neutral', children }: { tone?: keyof typeof tones; children: ReactNode }) => (
  <span className={cx('inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium', tones[tone])}>{children}</span>
);

export function Alert({ tone = 'red', children }: { tone?: 'red' | 'amber' | 'green'; children: ReactNode }) {
  const c = { red: 'border-red-200 bg-red-50 text-red-800', amber: 'border-amber-200 bg-amber-50 text-amber-900', green: 'border-emerald-200 bg-emerald-50 text-emerald-800' }[tone];
  return <div role={tone === 'red' ? 'alert' : 'status'} className={cx('rounded-md border px-3 py-2 text-sm', c)}>{children}</div>;
}

// ---------- Seasonal effects ----------
type Effect = 'none' | 'confetti' | 'snow' | 'petals' | 'leaves';
const effectColors: Record<Exclude<Effect, 'none'>, string[]> = {
  confetti: ['#ef4444', '#f59e0b', '#10b981', '#3b82f6', '#a855f7', '#ec4899'],
  snow: ['#ffffff', '#e0f2fe'],
  petals: ['#fbcfe8', '#f9a8d4', '#fce7f3'],
  leaves: ['#c2410c', '#d97706', '#a16207', '#b91c1c'],
};

/** Decorative falling particles over a container. Renders nothing when the visitor prefers reduced motion. */
export function ThemeEffect({ effect, density = 40 }: { effect: Effect; density?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || effect === 'none' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const ctx = canvas.getContext('2d')!;
    const colors = effectColors[effect];
    let w = 0, h = 0, raf = 0;
    const resize = () => {
      const r = canvas.getBoundingClientRect();
      w = canvas.width = r.width * devicePixelRatio;
      h = canvas.height = r.height * devicePixelRatio;
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    const ps = Array.from({ length: density }, () => ({
      x: Math.random() * w, y: Math.random() * h, s: (effect === 'snow' ? 2 + Math.random() * 3 : 4 + Math.random() * 5) * devicePixelRatio,
      vy: (0.4 + Math.random() * 1.1) * devicePixelRatio, sway: Math.random() * Math.PI * 2, rot: Math.random() * Math.PI,
      c: colors[Math.floor(Math.random() * colors.length)],
    }));
    const tick = () => {
      ctx.clearRect(0, 0, w, h);
      for (const p of ps) {
        p.y += p.vy; p.sway += 0.02; p.rot += 0.03;
        p.x += Math.sin(p.sway) * 0.6 * devicePixelRatio;
        if (p.y > h + 10) { p.y = -10; p.x = Math.random() * w; }
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot); ctx.fillStyle = p.c; ctx.globalAlpha = effect === 'snow' ? 0.9 : 0.8;
        if (effect === 'snow') { ctx.beginPath(); ctx.arc(0, 0, p.s, 0, Math.PI * 2); ctx.fill(); }
        else if (effect === 'confetti') ctx.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2);
        else { ctx.beginPath(); ctx.ellipse(0, 0, p.s, p.s / 2, 0, 0, Math.PI * 2); ctx.fill(); }
        ctx.restore();
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => { cancelAnimationFrame(raf); ro.disconnect(); };
  }, [effect, density]);
  if (effect === 'none') return null;
  return <canvas ref={ref} aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full" />;
}
