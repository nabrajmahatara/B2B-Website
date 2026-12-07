// The four storefront layouts. The theme decides colours and fonts; the layout decides how people shop:
// gallery (look at photos, pick a size), shelf (fill a basket quickly), catalogue (compare details), menu (order food).
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { formatMoney } from '@platform/shared';
import { api } from './api';
import { optionLabel, Picture, Stepper, useStore, wrap, type ProductPage, type PublicProduct, type PublicVariant } from './shop';

/** Products in the store's layout. Menu stores never reach here: their whole site is the menu. */
export function ProductList({ page, loading }: { page?: ProductPage; loading: boolean }) {
  const { t, store } = useStore();
  if (loading) return <p className="text-t-soft">{t.loading}</p>;
  if (!page?.items.length) return <p className="py-10 text-t-soft">{t.noProducts}</p>;
  if (store.layout === 'shelf') return <Shelf items={page.items} />;
  if (store.layout === 'catalogue') return <Catalogue items={page.items} />;
  return <Gallery items={page.items} />;
}

// ---------- Gallery: tall photos, a page per product ----------
function Gallery({ items }: { items: PublicProduct[] }) {
  const { t, store } = useStore();
  return (
    <ul className="grid grid-cols-2 gap-x-4 gap-y-9 sm:gap-x-6 md:grid-cols-3 lg:grid-cols-4">
      {items.map((p, i) => (
        <li key={p.id}>
          <Link to={`/products/${p.id}`} className="group block">
            <div className="relative aspect-[4/5] overflow-hidden rounded-t bg-t-card ring-1 ring-t-border ring-inset">
              <Picture src={p.images[0]} name={p.name} eager={i < 4} className="transition-transform duration-500 group-hover:scale-[1.03]" />
              {!p.in_stock && <span className="absolute left-2 top-2 rounded-t bg-t-bg px-2 py-0.5 text-xs font-medium">{t.outOfStock}</span>}
            </div>
            <p className="mt-3 line-clamp-2 font-medium leading-snug group-hover:underline">{p.name}</p>
            <p className="mt-0.5 text-[15px] tabular-nums text-t-soft">{p.variants.length > 1 && `${t.from} `}{formatMoney(p.price_from, store.currency)}</p>
          </Link>
        </li>
      ))}
    </ul>
  );
}

// ---------- Shelf: small cards, add from the list ----------
function Shelf({ items }: { items: PublicProduct[] }) {
  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
      {items.map((p, i) => <ShelfCard key={p.id} p={p} eager={i < 10} />)}
    </ul>
  );
}

function ShelfCard({ p, eager }: { p: PublicProduct; eager: boolean }) {
  const { t, store, cart } = useStore();
  const inStock = p.variants.filter((v) => v.in_stock);
  const [variantId, setVariantId] = useState(inStock[0]?.id ?? p.variants[0]?.id);
  const v = p.variants.find((x) => x.id === variantId);
  const inCart = v ? cart.qtyOf(v.id) : 0;
  const set = (n: number) => {
    if (!v) return;
    if (inCart === 0 && n > 0) cart.add({ variant_id: v.id, product_id: p.id, name: p.name, option: optionLabel(v), price: v.price, image: p.images[0], quantity: n });
    else cart.setQty(`${v.id}|`, n);
  };
  return (
    <li className="flex flex-col rounded-t bg-t-card p-3 ring-1 ring-t-border ring-inset">
      <Link to={`/products/${p.id}`} className="block aspect-square overflow-hidden rounded-t bg-t-bg">
        <Picture src={p.images[0]} name={p.name} eager={eager} fit="contain" />
      </Link>
      <Link to={`/products/${p.id}`} className="mt-2 line-clamp-2 text-[15px] leading-snug hover:underline">{p.name}</Link>
      <p className="mt-1 text-lg font-bold tabular-nums">{formatMoney(v?.price ?? p.price_from, store.currency)}</p>
      <div className="mt-auto pt-2">
        {p.variants.length > 1 && (
          <select aria-label={`${p.name}: ${t.options}`} value={variantId} onChange={(e) => setVariantId(e.target.value)}
            className="mb-2 h-9 w-full rounded-t border border-t-border bg-t-bg px-2 text-sm text-t-text">
            {p.variants.map((x) => <option key={x.id} value={x.id} disabled={!x.in_stock}>{optionLabel(x) || '—'}{x.in_stock ? '' : ` (${t.outOfStock})`}</option>)}
          </select>
        )}
        {!v?.in_stock ? <p className="py-2 text-sm text-t-soft">{t.outOfStock}</p>
          : inCart > 0 ? <Stepper size="sm" value={inCart} onChange={set} label={`${p.name}: ${t.quantity}`} />
          : <button type="button" onClick={() => set(1)} className="h-9 w-full rounded-t bg-t-accent text-sm font-semibold text-t-on-accent hover:opacity-90">{t.add}</button>}
      </div>
    </li>
  );
}

// ---------- Catalogue: rows with details ----------
/** "Key: Value" lines become a specification table; other lines stay as text. */
export function parseSpecs(description: string) {
  const specs: [string, string][] = [];
  const text: string[] = [];
  for (const line of description.split('\n')) {
    const m = line.match(/^\s*([^:]{1,40}):\s*(.+?)\s*$/);
    if (m && !/https?$/i.test(m[1])) specs.push([m[1].trim(), m[2]]);
    else if (line.trim()) text.push(line.trim());
  }
  return { specs, text: text.join('\n') };
}

function Catalogue({ items }: { items: PublicProduct[] }) {
  const { t, store } = useStore();
  return (
    <ul className="divide-y divide-t-border border-y border-t-border">
      {items.map((p, i) => {
        const { specs, text } = parseSpecs(p.description);
        return (
          <li key={p.id}>
            <Link to={`/products/${p.id}`} className="group grid grid-cols-[96px_1fr] gap-4 py-5 sm:grid-cols-[140px_1fr_auto] sm:gap-6">
              <div className="aspect-square overflow-hidden rounded-t bg-t-card ring-1 ring-t-border ring-inset"><Picture src={p.images[0]} name={p.name} eager={i < 4} fit="contain" /></div>
              <div className="min-w-0">
                <h3 className="font-t-heading text-lg font-bold leading-snug group-hover:underline sm:text-xl">{p.name}</h3>
                {specs.length > 0 && <p className="mt-1 text-sm text-t-soft">{specs.slice(0, 3).map(([k, v]) => `${k}: ${v}`).join('  /  ')}</p>}
                {text && <p className="mt-2 line-clamp-2 max-w-prose text-[15px] leading-relaxed">{text}</p>}
                <p className="mt-2 text-lg font-semibold tabular-nums sm:hidden">{formatMoney(p.price_from, store.currency)}</p>
              </div>
              <div className="col-start-2 flex items-center justify-between gap-4 text-sm sm:col-start-3 sm:flex-col sm:items-end sm:justify-start">
                <p className="hidden text-xl font-semibold tabular-nums sm:block">{p.variants.length > 1 && <span className="text-sm font-normal text-t-soft">{t.from} </span>}{formatMoney(p.price_from, store.currency)}</p>
                <p className="flex items-center gap-2"><span aria-hidden="true" className={`size-2 rounded-full ${p.in_stock ? 'bg-t-accent' : 'bg-t-soft'}`} />{p.in_stock ? t.inStock : t.outOfStock}</p>
                {p.variants.length > 1 && <p className="text-t-soft">{p.variants.length} {t.optionsCount}</p>}
              </div>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** Product page extra for the catalogue layout: specifications as a table. */
export function SpecTable({ specs }: { specs: [string, string][] }) {
  const { t } = useStore();
  if (!specs.length) return null;
  return (
    <table className="mt-8 w-full max-w-prose text-[15px]">
      <caption className="mb-2 text-left font-semibold">{t.specs}</caption>
      <tbody className="divide-y divide-t-border border-y border-t-border">
        {specs.map(([k, v]) => <tr key={k}><th scope="row" className="w-2/5 py-2 pr-4 text-left font-normal text-t-soft">{k}</th><td className="py-2">{v}</td></tr>)}
      </tbody>
    </table>
  );
}

// ---------- Menu: the whole site is one menu ----------
async function allProducts() {
  const items: PublicProduct[] = [];
  for (let page = 1; page <= 20; page++) { // shortcut: up to 960 menu items; a cafe menu is far smaller
    const res = await api<ProductPage>(`/storefront/products?limit=48&page=${page}`);
    items.push(...res.items);
    if (items.length >= res.total || !res.items.length) break;
  }
  return items.reverse(); // oldest first: the menu reads in the order the owner added items
}

export function Menu({ headline, subtext }: { headline: string; subtext?: string }) {
  const { t } = useStore();
  const q = useQuery({ queryKey: ['menu'], queryFn: allProducts });
  const sections = new Map<string, PublicProduct[]>();
  for (const p of q.data ?? []) sections.set(p.category || t.menu, [...(sections.get(p.category || t.menu) ?? []), p]);
  const slug = (s: string) => `m-${encodeURIComponent(s).replace(/%/g, '')}`;
  return (
    <div className={`${wrap} max-w-3xl pt-10`}>
      <h1 className="text-center font-t-heading text-4xl font-bold sm:text-5xl">{headline}</h1>
      {subtext && <p className="mx-auto mt-3 max-w-md text-center text-lg text-t-soft">{subtext}</p>}
      {sections.size > 1 && (
        <nav aria-label={t.categories} className="mt-8 flex flex-wrap justify-center gap-x-6 gap-y-2 border-y border-t-border py-3">
          {[...sections.keys()].map((s) => <a key={s} href={`#${slug(s)}`} className="text-[15px] font-medium hover:text-t-accent">{s}</a>)}
        </nav>
      )}
      {q.isPending && <p className="mt-10 text-center text-t-soft">{t.loading}</p>}
      {q.data && !q.data.length && <p className="mt-10 text-center text-t-soft">{t.noProducts}</p>}
      {[...sections].map(([name, items]) => (
        <section key={name} id={slug(name)} aria-labelledby={`${slug(name)}-h`} className="mt-12 scroll-mt-24">
          <h2 id={`${slug(name)}-h`} className="text-center font-t-heading text-2xl font-bold sm:text-3xl">{name}</h2>
          <ul className="mt-5 divide-y divide-t-border">{items.map((p) => <MenuItem key={p.id} p={p} />)}</ul>
        </section>
      ))}
    </div>
  );
}

function MenuItem({ p }: { p: PublicProduct }) {
  const { t, store, cart } = useStore();
  const [variantId, setVariantId] = useState(p.variants.find((v) => v.in_stock)?.id ?? p.variants[0]?.id);
  const [noting, setNoting] = useState(false);
  const [note, setNote] = useState('');
  const [added, setAdded] = useState(false);
  const v = p.variants.find((x) => x.id === variantId);
  const add = () => {
    if (!v) return;
    cart.add({ variant_id: v.id, product_id: p.id, name: p.name, option: optionLabel(v), price: v.price, image: p.images[0], quantity: 1, note: note.trim() || undefined });
    setNote(''); setNoting(false); setAdded(true);
  };
  const chip = (x: PublicVariant) => `rounded-t border px-3 py-1 text-sm ${x.id === v?.id ? 'border-t-text bg-t-text text-t-bg' : 'border-t-border hover:border-t-text'} ${!x.in_stock ? 'text-t-soft line-through' : ''}`;
  return (
    <li className="flex gap-4 py-5">
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <h3 className="font-semibold">{p.name}</h3>
          <span aria-hidden="true" className="min-w-6 flex-1 translate-y-[-4px] border-b border-dotted border-t-border" />
          <span className="font-semibold tabular-nums">{formatMoney(v?.price ?? p.price_from, store.currency)}</span>
        </div>
        {p.description && <p className="mt-1 text-[15px] leading-relaxed text-t-soft">{p.description}</p>}
        {v?.in_stock ? (
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
            {p.variants.length > 1 && (
              <div className="flex flex-wrap gap-2" role="group" aria-label={`${p.name}: ${t.options}`}>
                {p.variants.map((x) => <button key={x.id} type="button" aria-pressed={x.id === v?.id} disabled={!x.in_stock} onClick={() => { setVariantId(x.id); setAdded(false); }} className={chip(x)}>{optionLabel(x) || '—'}</button>)}
              </div>
            )}
            <button type="button" onClick={add} className="h-9 rounded-t bg-t-accent px-5 text-sm font-semibold text-t-on-accent hover:opacity-90">{t.add}</button>
            {!noting && <button type="button" onClick={() => setNoting(true)} className="text-sm underline decoration-t-border underline-offset-4 hover:decoration-current">{t.addNote}</button>}
            {added && <span role="status" className="text-sm">{t.added}. <Link to="/cart" className="font-medium underline">{t.viewCart}</Link></span>}
            {noting && (
              <label className="w-full text-sm">
                <span className="sr-only">{t.note}</span>
                <input autoFocus value={note} maxLength={140} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), add())}
                  placeholder={t.notePlaceholder} className="h-10 w-full rounded-t border border-t-border bg-t-card px-3 text-t-text placeholder:text-t-soft" />
              </label>
            )}
          </div>
        ) : <p className="mt-2 text-sm text-t-soft">{t.outOfStock}</p>}
      </div>
      {p.images[0] && <div className="size-20 shrink-0 overflow-hidden rounded-t bg-t-card sm:size-24"><Picture src={p.images[0]} name={p.name} /></div>}
    </li>
  );
}


