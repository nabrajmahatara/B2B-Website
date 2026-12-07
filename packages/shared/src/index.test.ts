import { describe, expect, it } from 'vitest';
import { contrastRatio, parseMoney, resolveLiveTheme, subdomainFromHost, subdomainSchema } from './index';

const t = (id: string, schedule: { start: string; end: string } | null) => ({ id, schedule });
const themes = [t('default', null), t('winter', { start: '12-01', end: '02-28' }), t('xmas', { start: '12-20', end: '12-26' })];
const auto = { theme_mode: 'automatic' as const, active_theme_id: 'default' };

describe('resolveLiveTheme', () => {
  it('manual mode ignores schedules', () => expect(resolveLiveTheme(themes, { ...auto, theme_mode: 'manual' }, '12-24')?.id).toBe('default'));
  it('shortest matching window wins', () => expect(resolveLiveTheme(themes, auto, '12-24')?.id).toBe('xmas'));
  it('windows wrap over New Year', () => expect(resolveLiveTheme(themes, auto, '01-15')?.id).toBe('winter'));
  it('falls back to the selected theme', () => expect(resolveLiveTheme(themes, auto, '07-01')?.id).toBe('default'));
});

describe('helpers', () => {
  it('parses money to minor units', () => {
    expect(parseMoney('12.5')).toBe(1250);
    expect(parseMoney('0.05')).toBe(5);
    expect(parseMoney('1.234')).toBeNull();
    expect(parseMoney('-1')).toBeNull();
  });
  it('extracts subdomains', () => {
    expect(subdomainFromHost('demo.localhost:5173', 'localhost')).toBe('demo');
    expect(subdomainFromHost('localhost:5173', 'localhost')).toBeNull();
    expect(subdomainFromHost('a.b.example.com', 'example.com')).toBeNull();
  });
  it('validates subdomains', () => {
    expect(subdomainSchema.safeParse('My-Shop').data).toBe('my-shop');
    expect(subdomainSchema.safeParse('admin').success).toBe(false);
    expect(subdomainSchema.safeParse('-bad').success).toBe(false);
  });
  it('computes contrast', () => expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21));
});

describe('starter themes', () => {
  it('all pass the contrast check and the schema', async () => {
    const { starterThemes, paletteThemes, contrastWarnings, themeInputSchema } = await import('./index');
    for (const t of [...starterThemes('Test Store'), ...paletteThemes('Test Store')]) {
      expect(themeInputSchema.safeParse(t).success, t.name).toBe(true);
      expect(contrastWarnings(t.colors), t.name).toEqual([]);
    }
  });
});

describe('csv', () => {
  it('round-trips quotes, commas and newlines', async () => {
    const { parseCsv, toCsv } = await import('./index');
    const rows = [['name', 'note'], ['Shawl, red', 'say "hi"\nthere'], ['=1+1', '-5']];
    expect(parseCsv(toCsv(rows))).toEqual([['name', 'note'], ['Shawl, red', 'say "hi"\nthere'], ["'=1+1", '-5']]);
    expect(parseCsv('a,b\r\n1,2\r\n\r\n')).toEqual([['a', 'b'], ['1', '2']]);
  });
});

describe('startOfDayIn', () => {
  it('handles Kathmandu (+05:45) and UTC', async () => {
    const { startOfDayIn } = await import('./index');
    expect(startOfDayIn('2026-12-06', 'Asia/Kathmandu').toISOString()).toBe('2026-12-05T18:15:00.000Z');
    expect(startOfDayIn('2026-12-06', 'UTC').toISOString()).toBe('2026-12-06T00:00:00.000Z');
  });
});

describe('billing periods', () => {
  it('adds months and clamps to the end of shorter months', async () => {
    const { addMonths, addInterval } = await import('./index');
    expect(addMonths(new Date('2026-01-31T10:00:00Z'), 1).toISOString()).toBe('2026-02-28T10:00:00.000Z');
    expect(addMonths(new Date('2028-01-31T10:00:00Z'), 1).toISOString()).toBe('2028-02-29T10:00:00.000Z');
    expect(addMonths(new Date('2026-11-15T00:00:00Z'), 2).toISOString()).toBe('2027-01-15T00:00:00.000Z');
    expect(addInterval(new Date('2026-03-01T00:00:00Z'), 'annual').toISOString()).toBe('2027-03-01T00:00:00.000Z');
  });
});

describe('isBirthday', () => {
  it('uses the store time zone and handles 29 February', async () => {
    const { isBirthday } = await import('./index');
    // 19:00 UTC on 6 Dec is already 7 Dec in Kathmandu (UTC+5:45).
    expect(isBirthday('1995-12-07', 'Asia/Kathmandu', new Date('2026-12-06T19:00:00Z'))).toBe(true);
    expect(isBirthday('1995-12-07', 'UTC', new Date('2026-12-06T19:00:00Z'))).toBe(false);
    expect(isBirthday('2000-02-29', 'UTC', new Date('2027-02-28T12:00:00Z'))).toBe(true); // not a leap year
    expect(isBirthday('2000-02-29', 'UTC', new Date('2028-02-28T12:00:00Z'))).toBe(false); // leap year: wait for the 29th
    expect(isBirthday('', 'UTC')).toBe(false);
  });
});
