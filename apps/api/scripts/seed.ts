// Sample data: two stores so tenant isolation can be seen by hand. Safe to re-run (existing stores are skipped).
import { config } from '../src/config.js';
import { hash } from '@node-rs/argon2';
import { backfillSubscriptions, ensurePlans } from '../src/billing.js';
import { connect, disconnect, plans, platformAdmins, repos, stores, subscriptions, transaction } from '../src/db.js';
import { createStore } from '../src/routes/signup.js';

const img = (seed: string) => `https://picsum.photos/seed/${seed}/600/600`;
const catalog = [
  { name: 'Handwoven Dhaka Shawl', category: 'Shawls', price: 3200, cost: 1800, variants: [['Red', 6], ['Maroon', 2]] },
  { name: 'Pashmina Scarf', category: 'Scarves', price: 4500, cost: 2600, variants: [['Cream', 12], ['Grey', 0]] },
  { name: 'Cotton Kurta', category: 'Clothing', price: 2200, cost: 1100, variants: [['S', 8], ['M', 15], ['L', 3]] },
  { name: 'Felt Wool Slippers', category: 'Footwear', price: 1500, cost: 700, variants: [['38', 10], ['40', 4]] },
  { name: 'Hemp Tote Bag', category: 'Bags', price: 1200, cost: 500, variants: [['Natural', 25]] },
  { name: 'Lokta Paper Journal', category: 'Gifts', price: 650, cost: 250, variants: [['A5', 40]] },
  { name: 'Singing Bowl (small)', category: 'Gifts', price: 2800, cost: 1500, variants: [['Brass', 1]] },
  { name: 'Topi Cap', category: 'Clothing', price: 800, cost: 350, variants: [['Dhaka', 18], ['Bhadgaule', 9]] },
] as const;

async function seedStore(subdomain: string, storeName: string, email: string) {
  if (await stores.bySubdomain(subdomain)) return console.log(`- ${subdomain}: exists, skipped`);
  const { store, owner } = await createStore({ store_name: storeName, owner_name: 'Demo Owner', email, password: 'demo-password-1', subdomain, business_type: 'clothing' });
  const r = repos(store.id);
  for (const [i, p] of catalog.entries()) {
    await transaction(async (tx) => {
      const product = await r.products.insert({ name: p.name, category: p.category, description: `${p.name} from ${storeName}.`, images: [img(`${subdomain}-${i}`)], online: true }, tx);
      const vs = await r.variants.insertMany(p.variants.map(([opt, qty], j) => ({
        product_id: product.id, sku: `${subdomain.toUpperCase()}-${i}-${j}`, [/^\d|^[SML]$/.test(opt) ? 'size' : 'color']: opt,
        cost_price: p.cost * 100, selling_price: p.price * 100, quantity: qty, low_stock_level: 3,
      })), tx);
      await r.movements.insertMany(vs.filter((v) => v.quantity > 0).map((v) => ({
        variant_id: v.id, product_id: product.id, delta: v.quantity, quantity_before: 0, quantity_after: v.quantity, reason: 'initial', user_id: owner.id,
      })), tx);
    });
  }
  console.log(`- ${subdomain}: created. Log in at http://${subdomain}.${config.ROOT_DOMAIN}:5173/admin with ${email} / demo-password-1`);
}

await connect(config.MONGO_URL);
await ensurePlans();
await backfillSubscriptions();
await seedStore('demo', 'Himalayan Threads', 'owner@demo.test');
await seedStore('second', 'Second Store', 'owner@second.test');
// The demo store gets the Growth plan so purchasing and reports are visible; "second" stays on Starter.
const growth = (await plans.all()).find((p) => p.code === 'growth');
const demo = await stores.bySubdomain('demo');
if (growth && demo) await subscriptions.update(demo.id, { plan_id: growth.id });
if (!(await platformAdmins.byEmail('admin@platform.test'))) {
  await platformAdmins.insert({ email: 'admin@platform.test', name: 'Platform Admin', password_hash: await hash('admin-password-1') });
}
console.log(`- platform admin: http://admin.${config.ROOT_DOMAIN}:5175 with admin@platform.test / admin-password-1`);
await disconnect();
process.exit(0); // the signup module opens a Redis connection that would keep the process alive
