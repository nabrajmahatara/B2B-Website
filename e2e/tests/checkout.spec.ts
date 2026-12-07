// Website checkout with each payment method the store offers (Khalti needs a real Khalti test key, so it is not here).
import { expect, test, type Page } from '@playwright/test';
import { ownerLogin, site, state } from '../helpers';

async function fillCart(page: Page, product: string) {
  const { shop } = state();
  await page.goto(`${site(shop.subdomain)}/products`);
  await page.getByRole('link', { name: product }).first().click();
  await page.getByRole('button', { name: 'Add to cart' }).click();
  await page.goto(`${site(shop.subdomain)}/cart`);
  await page.getByLabel('Full name').fill('Ram Thapa');
  await page.getByLabel('Phone').fill('9801234567');
  await page.getByLabel('Delivery address').fill('Baneshwor, Kathmandu');
}

test('cash on delivery: the order is placed at once and reaches the dashboard as new', async ({ page }) => {
  const { shop } = state();
  await fillCart(page, 'Dhaka Topi');
  await page.getByLabel('Cash on delivery').check();
  await page.getByRole('button', { name: /Place order/ }).click();
  await expect(page.getByRole('heading', { name: 'Thank you! Your order is placed.' })).toBeVisible();
  const number = (await page.getByText(/^#\d+$/).textContent())!;

  await ownerLogin(page, shop);
  await page.goto(`${site(shop.subdomain)}/admin/orders`);
  const row = page.getByRole('row', { name: new RegExp(`${number}\\b`) });
  await expect(row).toContainText('Ram Thapa');
  await expect(row).toContainText('new');
});

test('bank transfer: the order waits for payment until staff press Payment received', async ({ page }) => {
  const { shop } = state();
  await fillCart(page, 'Pashmina Shawl');
  await page.getByLabel('Bank transfer').check();
  await expect(page.getByText('01234567890123')).toBeVisible();
  await page.getByLabel(/Transfer reference/).fill('FT-E2E-1');
  await page.getByRole('button', { name: /Place order/ }).click();
  await expect(page.getByRole('heading', { name: 'Order placed. Waiting for your bank transfer.' })).toBeVisible();
  const number = (await page.getByText(/^#\d+$/).textContent())!;

  await ownerLogin(page, shop);
  await page.goto(`${site(shop.subdomain)}/admin/orders`);
  await page.getByRole('link', { name: number, exact: true }).click();
  await expect(page.getByText(/FT-E2E-1/).first()).toBeVisible();
  await page.getByRole('button', { name: 'Payment received' }).click();
  await expect(page.getByText('paid', { exact: true }).first()).toBeVisible();
});

test('eSewa: the customer is sent to eSewa with a signed request; cancelling there brings them back to try again', async ({ page }) => {
  // Stand in for eSewa's page: the real sandbox has a reCAPTCHA, and the suite must not depend on an outside site.
  let posted: URLSearchParams | null = null;
  await page.route('https://rc-epay.esewa.com.np/**', async (route) => {
    posted = new URLSearchParams(route.request().postData() ?? '');
    await route.fulfill({ contentType: 'text/html', body: '<h1>eSewa test page</h1>' });
  });
  await fillCart(page, 'Pashmina Shawl');
  await page.getByLabel('eSewa').check();
  await page.getByRole('button', { name: /Pay .*eSewa/ }).click();
  await expect(page.getByRole('heading', { name: 'eSewa test page' })).toBeVisible();

  const form = posted as URLSearchParams | null;
  expect(form?.get('product_code')).toBe('EPAYTEST');
  expect(form?.get('total_amount')).toBe('3500.00'); // NPR 3,500, the shawl
  expect(form?.get('signature')).toBeTruthy();
  // The customer cancels at eSewa: eSewa sends them to our failure address.
  await page.goto(form!.get('failure_url')!);
  await expect(page.getByRole('heading', { name: 'The payment did not go through.' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Try paying again' })).toBeVisible();
});
